"""Python lane of ``fixtures/rules-names-conformance``: every name the shared model's rules and
systems declare has its constant, and a renamed one breaks the import that used it."""
from __future__ import annotations

import json
import re
import runpy
import subprocess
import sys
from collections.abc import Callable
from enum import Enum
from pathlib import Path
from typing import Any

import pytest

from metaobjects import load_uris
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.rules_names_generator import rules_names_generator
from metaobjects.codegen.rule_names_walk import member
from metaobjects.codegen.runner import RunGenResult, run_gen
from tests.proof import prove_case

CORPUS = Path(__file__).parents[4] / "fixtures" / "rules-names-conformance"
EXPECTED: dict[str, Any] = json.loads((CORPUS / "expected.json").read_text(encoding="utf-8"))
Edit = Callable[[str], str]


def _generate(
    tmp: Path, edit: Edit = lambda s: s, layout: str = "package", entities: list[str] | None = None,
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
        generators=[names_generator(), rules_names_generator()], entity_filter=entities,
    )
    files = {p.relative_to(out).as_posix(): p.read_text(encoding="utf-8") for p in out.rglob("*.py")}
    return {k: v for k, v in files.items() if not k.endswith(("_names.py", "__init__.py"))}, result


def _expected() -> dict[str, dict[str, object]]:
    """Module path -> constant -> value, for every name the fixture lists."""
    all_: dict[str, dict[str, object]] = {}

    def at(node: dict[str, Any], stem: str) -> dict[str, object]:
        return all_.setdefault(f"{node['package'].replace('::', '/')}/{stem}.py", {})

    for p in EXPECTED["packages"]:
        stem = p["package"].split("::")[-1]
        at(p, f"{stem}_rule_permissions")[f"{stem.upper()}_RULE_PERMISSIONS"] = tuple(p["permissions"])
        codes = at(p, f"{stem}_rule_error_codes")
        codes[f"{stem.upper()}_BUSINESS_ERRORS"] = tuple(p["businessErrors"])
        codes.update({f"RULE_ERROR_{c.upper()}": c for c in EXPECTED["shellErrors"]})
    for cycle in EXPECTED["lifecycles"]:
        module = at(cycle, f"{cycle['entity'].lower()}_rules")
        cls = f"{cycle['entity']}{cycle['field'].capitalize()}"
        base = f"{cycle['entity']}_{cycle['field']}".upper()
        module[f"{cls}State"] = {member(s): s for s in cycle["states"]}
        module[f"{cls}Transition"] = {member(t["name"]): t["name"] for t in cycle["transitions"]}
        module[f"{base}_FIELD"] = cycle["field"]
        module[f"{base}_INITIAL"] = cycle["initial"]
        module[f"{base}_TERMINAL_STATES"] = tuple(cycle["terminal"])
        for t in cycle["transitions"]:
            if t["permission"] is not None:
                module[f"{base}_{member(t['name'])}_PERMISSION"] = t["permission"]
    for api in EXPECTED["apis"]:
        module = at(api, f"{api['name'].lower()}_operations")
        module[f"{api['name'].upper()}_API_FULL_NAME"] = api["fullName"]
        for op in api["operations"]:
            base = f"{api['name'].upper()}_{member(op['name'])}"
            module[f"{base}_NAME"] = op["name"]
            if op["permission"] is not None:
                module[f"{base}_PERMISSION"] = op["permission"]
            module.update({f"{base}_ERROR_{member(e)}": e for e in op["errors"]})
    for system in EXPECTED["systems"]:
        upper = system["name"].upper()
        if system["jobs"]:
            jobs = at(system, f"{system['name'].lower()}_jobs")
            entries = []
            for job in system["jobs"]:
                entry = (job["name"], job["schedule"], job["timeZone"])
                entries.append(entry)
                jobs[member(job["name"])] = entry
                jobs[f"{upper}_JOB_{member(job['name'])}_FULL_NAME"] = job["fullName"]
            jobs[f"{upper}_JOBS"] = tuple(entries)
        for r in system["resources"]:
            base = f"{upper}_RESOURCE_{member(r['name'])}"
            at(system, f"{system['name'].lower()}_resources").update({
                f"{base}_NAME": r["name"], f"{base}_KIND": r["kind"], f"{base}_FULL_NAME": r["fullName"],
            })
    return all_


def _constants(tmp: Path, source: str) -> dict[str, object]:
    """What a generated module defines."""
    module = tmp / "module.py"
    module.write_text(source, encoding="utf-8")
    defined = {
        k: v for k, v in runpy.run_path(str(module)).items()
        if not k.startswith("__") and k not in {"annotations", "Final", "NamedTuple", "JobSchedule", "StrEnum"}
    }
    return {
        k: {m.name: m.value for m in v} if isinstance(v, type) and issubclass(v, Enum) else v
        for k, v in defined.items()
    }


def test_every_name_in_the_model_has_its_constant_and_nothing_else_does(tmp_path: Path) -> None:
    files, result = _generate(tmp_path)
    assert result.warnings == []
    assert {path: _constants(tmp_path, source) for path, source in files.items()} == _expected()
    prove_case("rules-names-conformance/expected")


def test_renaming_an_operation_a_job_or_a_resource_breaks_the_import_that_used_it(tmp_path: Path) -> None:
    def import_(tree: str, line: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "-c", line], cwd=tmp_path / tree, capture_output=True, text=True, check=False)

    def rename(s: str) -> str:
        return (s.replace('"priceCheck"', '"quotePrice"').replace('"drops"', '"uploads"')
                .replace('"nightlyExport"', '"eveningExport"'))

    _generate(tmp_path / "before")
    _generate(tmp_path / "after", rename)
    for module, old, new in (
        ("shipping_operations", "SHIPPING_PRICE_CHECK_NAME", "SHIPPING_QUOTE_PRICE_NAME"),
        ("warehouse_jobs", "WAREHOUSE_JOB_NIGHTLY_EXPORT_FULL_NAME", "WAREHOUSE_JOB_EVENING_EXPORT_FULL_NAME"),
        ("warehouse_resources", "WAREHOUSE_RESOURCE_DROPS_FULL_NAME", "WAREHOUSE_RESOURCE_UPLOADS_FULL_NAME"),
    ):
        line = f"from gen.acme.shipping.{module} import "
        assert import_("before", line + old).returncode == 0
        assert import_("after", line + new).returncode == 0
        broken = import_("after", line + old)
        assert broken.returncode != 0 and f"cannot import name '{old}'" in broken.stderr, broken.stderr


@pytest.mark.parametrize("taken", ["warehouse_resources", "shipping_operations", "shipping_rule_error_codes"])
def test_a_names_module_never_takes_the_name_of_an_object(tmp_path: Path, taken: str) -> None:
    files, result = _generate(tmp_path, lambda s: s.replace('"PriceCheckInput"', f'"{taken}"'))
    assert f"acme/shipping/{taken}.py" not in files
    assert len(result.warnings) == 1 and f"acme::shipping::{taken} already takes" in result.warnings[0]


def test_in_the_flat_layout_the_second_of_two_clashing_nodes_is_left_out(tmp_path: Path) -> None:
    files, result = _generate(tmp_path, layout="flat")
    # Two APIs called Shipping and two systems called Warehouse; the package lists do not clash.
    assert len(result.warnings) == 2, result.warnings
    assert {"shipping_rule_error_codes.py", "returns_rule_error_codes.py"} <= set(files)
    assert len(re.findall("_FULL_NAME", files["shipping_operations.py"])) == 1


def test_a_run_that_selects_an_entity_writes_the_same_bytes(tmp_path: Path) -> None:
    whole, _ = _generate(tmp_path / "all")
    narrowed, _ = _generate(tmp_path / "one", entities=["PriceCheckInput"])
    assert whole.keys() - narrowed.keys() == {"acme/shipping/shipment_rules.py"}
    assert all(whole[path] == source for path, source in narrowed.items())


@pytest.mark.parametrize(("old", "new", "both"), [
    ("openShipments", "price_check", ("priceCheck", "price_check")),
    ("labelJobs", "drops_full", ("drops", "drops_full")),
])
def test_two_names_that_fold_into_one_constant_are_refused_naming_both(
    tmp_path: Path, old: str, new: str, both: tuple[str, str],
) -> None:
    with pytest.raises(ValueError, match="both become the name") as refused:
        _generate(tmp_path, lambda s: s.replace(f'"{old}"', f'"{new}"'))
    assert all(re.search(rf"""['"]{name}['"]""", str(refused.value)) for name in both)
