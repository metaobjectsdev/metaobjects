"""Python lane of ``fixtures/full-name-conformance``: every object's generated names module
carries the object's own full name, and a renamed object breaks the import that used it."""
from __future__ import annotations

import json
import runpy
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from metaobjects import load_uris
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.names_generator import _member, names_generator
from metaobjects.codegen.runner import RunGenResult, run_gen
from tests.proof import prove_together

CORPUS = Path(__file__).parents[4] / "fixtures" / "full-name-conformance"
EXPECTED: dict[str, Any] = json.loads((CORPUS / "expected.json").read_text(encoding="utf-8"))
Edit = Callable[[str], str]
#: One Python run refuses two STORED objects whose names make one collection name
#: (ERR_COLLECTION_NAME_COLLISION), so a run here leaves one of the two shipments out.
RETURNED = "acme::shipping::returns::Shipment"
SHIPPED = "acme::shipping::Shipment"


def _generate(
    tmp: Path, edit: Edit = lambda s: s, layout: str = "package", entities: list[str] | None = None,
    without: str = RETURNED,
) -> tuple[dict[str, str], RunGenResult]:
    models = tmp / "model"
    models.mkdir(parents=True)
    for p in sorted((CORPUS / "model").glob("*.json")):
        (models / p.name).write_text(edit(p.read_text(encoding="utf-8")), encoding="utf-8")
    loaded = load_uris([p.as_uri() for p in sorted(models.glob("*.json"))])
    assert not loaded.errors, [e.message for e in loaded.errors]
    out = tmp / "gen"
    result = run_gen(
        GenConfig(out_dir=str(out), output_layout=layout), loaded.root,
        generators=[names_generator()], entity_filter=entities,
        select=lambda key: key != without,
    )
    files = {p.relative_to(out).as_posix(): p.read_text(encoding="utf-8") for p in out.rglob("*_names.py")}
    return files, result


def _path(o: dict[str, Any]) -> str:
    snake = "".join(f"_{c.lower()}" if c.isupper() else c for c in o["name"]).lstrip("_")
    return f"{o['package'].replace('::', '/')}/{snake}_names.py"


def _import(tree: Path, module: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-c", module], cwd=tree, capture_output=True, text=True, check=False)


@pytest.fixture(scope="module")
def whole(tmp_path_factory: pytest.TempPathFactory) -> dict[str, str]:
    files, result = _generate(tmp_path_factory.mktemp("names"))
    other, other_result = _generate(tmp_path_factory.mktemp("other"), without=SHIPPED)
    assert result.warnings == [] and other_result.warnings == []
    # An object both runs generate has the same bytes in both.
    assert all(other[path] == files[path] for path in files.keys() & other.keys())
    return {**files, **other}


_passed = prove_together("full-name-conformance/expected", 1 + len(EXPECTED["objects"]))


def test_exactly_the_listed_objects_have_a_names_module(whole: dict[str, str]) -> None:
    assert set(whole) == {_path(o) for o in EXPECTED["objects"]}
    _passed()


@pytest.mark.parametrize("o", EXPECTED["objects"], ids=lambda o: o["fullName"])
def test_every_object_names_itself(o: dict[str, Any], whole: dict[str, str], tmp_path: Path) -> None:
    upper = o["name"].upper()
    source = whole[_path(o)]
    if o["form"] == "names":
        # Only what is true of an object with no table; it imports no other generated module.
        assert "COLUMN" not in source and "SOURCE_" not in source and "from ." not in source
        module = tmp_path / "names.py"
        module.write_text(source, encoding="utf-8")
        consts = runpy.run_path(str(module))
        assert consts[f"{upper}_NAME"] == o["name"]
        assert consts[f"{upper}_FULL_NAME"] == o["fullName"]
        fields = sorted(v for k, v in consts.items() if k.startswith(f"{upper}_") and k.endswith("_FIELD"))
        assert fields == o["fields"]
        _passed()
        return
    assert f'{upper}_NAME: Final[str] = "{o["name"]}"' in source
    assert f'{upper}_FULL_NAME: Final[str] = "{o["fullName"]}"' in source
    for field in o["fields"]:
        assert f"{upper}_{_member(field)}_FIELD: Final[str]" in source
    if o["form"] == "fragment":
        assert "SOURCE_" not in source
    else:
        assert f'= "{o["physical"]}"' in source
    _passed()


def test_renaming_an_object_breaks_the_import_that_used_it(tmp_path: Path) -> None:
    code = (
        "from gen.acme.shipping.shipment_names import SHIPMENT_FULL_NAME\n"
        "from gen.acme.shipping.address_names import ADDRESS_FULL_NAME\n"
        "print(SHIPMENT_FULL_NAME, ADDRESS_FULL_NAME)"
    )
    _generate(tmp_path / "before")
    before = _import(tmp_path / "before", code)
    assert before.stdout.split() == ["acme::shipping::Shipment", "acme::shipping::Address"], before.stderr

    def rename(s: str) -> str:
        return (s.replace('"Shipment"', '"Consignment"').replace('"Shipment.', '"Consignment.')
                .replace('"Address"', '"PostalAddress"'))

    _generate(tmp_path / "after", rename, without=RETURNED.replace("Shipment", "Consignment"))
    for line in code.splitlines()[:2]:
        broken = _import(tmp_path / "after", line)
        assert broken.returncode != 0
        assert "ModuleNotFoundError" in broken.stderr, broken.stderr


def test_in_the_flat_layout_the_second_of_two_clashing_objects_is_left_out(tmp_path: Path) -> None:
    files, result = _generate(tmp_path / "all", layout="flat")
    owner = files["address_names.py"]
    assert len(result.warnings) == 1 and "Address: no names file is written" in result.warnings[0]
    # The same object owns the name when the run selects an entity.
    narrowed, _ = _generate(tmp_path / "one", layout="flat", entities=["Address"])
    assert narrowed == {"address_names.py": owner}


def test_an_object_itself_called_address_names_keeps_its_name(tmp_path: Path) -> None:
    files, result = _generate(
        tmp_path, lambda s: s.replace('"ReturnLabel"', '"address_names"'), entities=["Address"])
    assert set(files) == {"acme/shipping/returns/address_names.py"}
    assert any("acme::shipping::address_names already takes" in w for w in result.warnings)


def test_colliding_field_names_leave_a_value_object_out_and_the_run_goes_on(tmp_path: Path) -> None:
    files, result = _generate(tmp_path, lambda s: s.replace('"street"', '"street_line"').replace(
        '"postCode"', '"streetLine"'))
    assert "acme/shipping/address_names.py" not in files
    assert "acme/shipping/shipment_names.py" in files
    assert any("streetLine" in w for w in result.warnings)


def test_a_value_object_a_stored_object_extends_keeps_its_columns(tmp_path: Path) -> None:
    model = tmp_path / "m.json"
    model.write_text(json.dumps({"metadata.root": {"package": "acme::probe", "children": [
        {"object.value": {"name": "Audit", "children": [{"field.string": {"name": "createdBy"}}]}},
        {"object.entity": {"name": "Order", "extends": "Audit", "children": [
            {"source.rdb": {"@table": "orders"}},
            {"field.long": {"name": "id"}},
            {"identity.primary": {"name": "pk", "@fields": "id"}},
        ]}},
    ]}}), encoding="utf-8")
    texts = []
    for i, only in enumerate((None, ["Audit"])):
        out = tmp_path / str(i)
        run_gen(GenConfig(out_dir=str(out)), load_uris([model.as_uri()]).root,
                generators=[names_generator()], entity_filter=only)
        texts.append((out / "audit_names.py").read_text(encoding="utf-8"))
    assert 'AUDIT_CREATED_BY_COLUMN: Final[str] = "created_by"' in texts[0]
    assert texts[0] == texts[1]
