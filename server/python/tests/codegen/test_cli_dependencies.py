"""FR-023 Task 18 — the Python CLI's collection-aware `gen`/`verify --codegen`:
a dependency's objects are excluded from codegen selection by default
(DESIGN §11.1 item 2); `scope.include` naming the dependency's package opts it
in; a target's `entities:` (or `--entities`) naming ONLY an excluded import
refuses with exit 2; `verify --codegen` shares the same selection as `gen`.

Uses the plan's reference fixtures verbatim (`APP`, `LOCK_V1`, the pinned
`acme-common-v1.json` artifact) — see
`.superpowers/sdd/2026-09-11-fr-023-phase-1a/global-constraints.md`.
"""
from __future__ import annotations

import importlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from metaobjects.cli import main
from tests.proof import prove_case, prove_together

_CORPUS_ARTIFACT = (
    Path(__file__).resolve().parents[4]
    / "fixtures"
    / "dependency-conformance"
    / "artifacts"
    / "acme-common-v1.json"
)

_APP_JSON = (
    '{"metadata.root":{"package":"app","children":[{"object.entity":{"name":"Order",'
    '"children":[{"source.rdb":{"@table":"orders"}},{"field.long":{"name":"id"}},'
    '{"identity.primary":{"name":"pk","@fields":["id"]}}]}}]}}'
)

_LOCK_V1 = {
    "schema_version": 1,
    "dependencies": {
        "acme-common": {
            "version": "1.0.0",
            "metamodelVersion": "1.0",
            "resolvedFrom": {"path": "../acme-common/metaobjects"},
            "artifact": "acme-common.metaobjects.json",
            "integrity": "sha256-10fbf886e22faceca32c56e5e647c3ff1c82f503e638cba3bd3aa9390f7c409d",
            "packages": ["acme::common"],
            "nodes": [
                "acme::common::Address",
                "acme::common::Audited",
                "acme::common::Customer",
            ],
        }
    },
}


def _consumer(
    tmp_path: Path,
    *,
    scope_include: list[str] | None = None,
    target_entities: list[str] | None = None,
    generators: str = "names",
) -> Path:
    """A consumer project: APP + SNAP + CONFIG_REF + LOCK_V1, with one
    `metaobjects.config.yaml` target (`generators: [names]`)."""
    (tmp_path / "metaobjects").mkdir()
    (tmp_path / "metaobjects" / "meta.app.json").write_text(_APP_JSON)

    metaobjects_dir = tmp_path / ".metaobjects"
    deps_dir = metaobjects_dir / "deps" / "acme-common"
    deps_dir.mkdir(parents=True)
    shutil.copyfile(_CORPUS_ARTIFACT, deps_dir / "acme-common.metaobjects.json")

    config_json: dict[str, object] = {
        "schema_version": 1,
        "sources": [],
        "dependencies": [{"name": "acme-common", "path": "../acme-common/metaobjects"}],
    }
    if scope_include is not None:
        config_json["scope"] = {"include": scope_include}
    (metaobjects_dir / "config.json").write_text(json.dumps(config_json))
    (metaobjects_dir / "deps.lock.json").write_text(json.dumps(_LOCK_V1))

    entities_line = f"\n    entities: {json.dumps(target_entities)}" if target_entities else ""
    (tmp_path / "metaobjects.config.yaml").write_text(
        "metadata: metaobjects\n"
        "targets:\n"
        "  main:\n"
        "    outDir: gen\n"
        f"    generators: [{generators}]{entities_line}\n"
    )
    return tmp_path / "metaobjects.config.yaml"


def test_gen_excludes_the_dependencys_entities_by_default(tmp_path: Path) -> None:
    cfg = _consumer(tmp_path)
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 0
    assert (tmp_path / "gen" / "order_names.py").exists()
    assert not (tmp_path / "gen" / "customer_names.py").exists()


def test_agent_schema_page_leaves_the_dependencys_objects_out(tmp_path: Path) -> None:
    # agent/schema.md documents the project's own storage: the local Order, never an import.
    cfg = _consumer(tmp_path, generators="agent-docs")
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 0
    schema = (tmp_path / "gen" / "agent" / "schema.md").read_text()
    assert "app::Order" in schema
    for imported in ("Customer", "Address", "Audited", "acme::common"):
        assert imported not in schema, imported


def test_gen_scope_include_naming_the_package_opts_it_in(tmp_path: Path) -> None:
    cfg = _consumer(tmp_path, scope_include=["acme::common::**"])
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 0
    assert (tmp_path / "gen" / "order_names.py").exists()
    assert (tmp_path / "gen" / "customer_names.py").exists()


def test_gen_a_wildcard_scope_include_does_not_opt_the_package_in(tmp_path: Path) -> None:
    # `acme::**` REACHES the package's nodes without NAMING it literally
    # (`explicitly_includes`) — the default exclusion still applies.
    cfg = _consumer(tmp_path, scope_include=["acme::**"])
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 0
    assert (tmp_path / "gen" / "order_names.py").exists()
    assert not (tmp_path / "gen" / "customer_names.py").exists()


def test_gen_target_naming_an_excluded_import_refuses_with_exit_2(
    tmp_path: Path, capsys
) -> None:
    cfg = _consumer(tmp_path, target_entities=["Customer"])
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 2
    err = capsys.readouterr().err
    assert "'Customer'" in err
    assert "acme-common" in err
    assert "scope.include" in err
    assert not (tmp_path / "gen").exists()


def test_gen_target_naming_an_excluded_import_is_fine_once_scope_includes_it(
    tmp_path: Path,
) -> None:
    cfg = _consumer(tmp_path, scope_include=["acme::common::**"], target_entities=["Customer"])
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 0
    assert (tmp_path / "gen" / "customer_names.py").exists()
    assert not (tmp_path / "gen" / "order_names.py").exists()


def test_verify_codegen_shares_the_selection_with_gen(tmp_path: Path) -> None:
    cfg = _consumer(tmp_path)
    assert main(["gen", "--config", str(cfg)]) == 0
    # Fresh gen, same selection → verify --codegen must see no drift, and must
    # NOT regenerate the excluded customer_names.py and report it "missing".
    assert main(["verify", "--codegen", "--config", str(cfg)]) == 0


def test_verify_codegen_shares_the_selection_after_scope_widens(tmp_path: Path) -> None:
    cfg = _consumer(tmp_path, scope_include=["acme::common::**"])
    assert main(["gen", "--config", str(cfg)]) == 0
    assert main(["verify", "--codegen", "--config", str(cfg)]) == 0


def test_gen_a_stale_snapshot_is_refused_before_generation(tmp_path: Path, capsys) -> None:
    """Step 2's fifth scenario: editing one byte of the committed snapshot must
    make `resolve_metadata_location` -> `build_collection` -> `verify_snapshot`
    raise `ERR_DEPENDENCY_SNAPSHOT_STALE` BEFORE anything is loaded or
    generated — never a partial/stale `gen/` directory."""
    cfg = _consumer(tmp_path)
    artifact = tmp_path / ".metaobjects" / "deps" / "acme-common" / "acme-common.metaobjects.json"
    data = bytearray(artifact.read_bytes())
    data[0] ^= 0xFF  # one bit-flipped byte -> the lock's pinned sha256 no longer matches
    artifact.write_bytes(bytes(data))

    rc = main(["gen", "--config", str(cfg)])
    assert rc != 0
    err = capsys.readouterr().err
    # `_resolve_metadata_location_or_print_error` prints `str(exc)` — a
    # ParseError's message, not its `.code` — so the STALE code itself is not
    # a substring; the message text IS the coded diagnostic here.
    assert "does not match the lock" in err
    assert "run `meta deps sync`" in err
    # The "before generation" half: no gen/ directory at all, not even a
    # partial one — the failure must happen in resolution, before run_gen ever
    # gets a root to generate from.
    assert not (tmp_path / "gen").exists()


_CORPUS_DIR = Path(__file__).resolve().parents[4] / "fixtures" / "dependency-conformance"


def _corpus_case(name: str) -> dict[str, object]:
    cases = json.loads((_CORPUS_DIR / "cases.json").read_text(encoding="utf-8"))["cases"]
    return next(c for c in cases if c["name"] == name)


def _materialize_corpus_case(tmp_path: Path, case: dict[str, object], layout: str = "flat") -> Path:
    for rel, content in case["tree"].items():
        dest = tmp_path / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(content, encoding="utf-8")
    for rel, corpus_rel in (case.get("treeFiles") or {}).items():
        dest = tmp_path / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(_CORPUS_DIR / corpus_rel, dest)
    meta_dir = tmp_path / ".metaobjects"
    meta_dir.mkdir(parents=True, exist_ok=True)
    if case.get("config") is not None:
        (meta_dir / "config.json").write_text(json.dumps(case["config"]), encoding="utf-8")
    if case.get("lock") is not None:
        (meta_dir / "deps.lock.json").write_text(json.dumps(case["lock"]), encoding="utf-8")
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text(
        "metadata: metaobjects\n"
        f"outputLayout: {layout}\n"
        "targets:\n"
        "  main:\n"
        "    outDir: gen\n"
        "    generators: [entity, names, filter-allowlist]\n",
        encoding="utf-8",
    )
    return cfg


def _short(fqn: str) -> str:
    return fqn.rsplit("::", 1)[-1]


_LAYOUTS = ["flat", "package"]
_GENERATED = {
    name: prove_together(f"dependency-conformance/cases#{name}", len(_LAYOUTS))
    for name in (
        "a-dependency-value-object-an-own-entity-reaches-is-generated",
        "a-scope-include-naming-the-package-still-generates-all-of-it",
    )
}


@pytest.mark.parametrize("layout", _LAYOUTS)
@pytest.mark.parametrize("case_name", list(_GENERATED))
def test_reached_dependency_value_object_generates_and_imports(
    tmp_path: Path, layout: str, case_name: str
) -> None:
    case = _corpus_case(case_name)
    cfg = _materialize_corpus_case(tmp_path, case, layout=layout)
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 0

    out_dir = tmp_path / "gen"
    written = sorted(out_dir.rglob("*.py"))
    assert written
    all_text = "\n".join(f"{p.relative_to(out_dir)}\n{p.read_text(encoding='utf-8')}" for p in written)

    for want in case["expectGenerated"]:
        name = _short(want)
        assert re.search(rf"\bclass {re.escape(name)}\b", all_text), (
            f"{want} should be generated; saw {[str(p.relative_to(out_dir)) for p in written]}"
        )
    for absent in case.get("expectNotGenerated") or []:
        assert _short(absent) not in all_text, f"{absent} should not be generated"

    # Compile proof: import every generated module and check for undefined names with ruff F821.
    pkg_name = f"dep_vo_{tmp_path.name.replace('-', '_')}"
    pkg_dir = tmp_path / pkg_name
    out_dir.rename(pkg_dir)
    sys.path.insert(0, str(tmp_path))
    try:
        for path in sorted(pkg_dir.rglob("*.py")):
            dotted = ".".join(path.relative_to(tmp_path).with_suffix("").parts)
            if dotted.endswith(".__init__"):
                dotted = dotted[: -len(".__init__")]
            importlib.import_module(dotted)
    finally:
        sys.path.remove(str(tmp_path))
        for mod in [m for m in sys.modules if m == pkg_name or m.startswith(f"{pkg_name}.")]:
            del sys.modules[mod]

    proc = subprocess.run(
        [
            sys.executable, "-m", "ruff", "check",
            "--no-cache", "--isolated",
            "--select", "F821,F822,F811,E9",
            "--output-format", "concise",
            str(pkg_dir),
        ],
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    _GENERATED[case_name]()


def test_reached_dependency_value_object_excluded_by_scope_stops_generation(
    tmp_path: Path, capsys
) -> None:
    case = _corpus_case("a-reached-dependency-value-object-that-scope-excludes-stops-generation")
    cfg = _materialize_corpus_case(tmp_path, case)
    rc = main(["gen", "--config", str(cfg)])
    assert rc != 0
    err = capsys.readouterr().err
    for part in case["expectGenerateError"].values():
        assert part in err, f"expected {part!r} in stderr:\n{err}"
    out_dir = tmp_path / "gen"
    assert not out_dir.exists() or not list(out_dir.rglob("*.py"))
    prove_case(f"dependency-conformance/cases#{case['name']}")
