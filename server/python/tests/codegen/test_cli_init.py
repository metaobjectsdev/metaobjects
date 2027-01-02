"""`metaobjects init` scaffolds a config and a metadata directory, and never overwrites."""
from __future__ import annotations

import json
from pathlib import Path

from metaobjects.api_settings import ApiPagination
from metaobjects.cli import main
from metaobjects.config.neutral_config import read_neutral_config


def test_init_writes_a_config_with_no_docs_generator_and_a_loadable_model(
    tmp_path: Path, capsys
) -> None:
    assert main(["init", "--root", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "wrote metaobjects.config.yaml" in out and "wrote metaobjects/meta.app.yaml" in out
    assert "api-docs" not in (tmp_path / "metaobjects.config.yaml").read_text()
    assert main(["gen", "--strict", "--config", str(tmp_path / "metaobjects.config.yaml")]) == 0


def test_init_with_docs_wires_api_docs_and_gen_runs(tmp_path: Path) -> None:
    assert main(["init", "--with-docs", "--root", str(tmp_path)]) == 0
    cfg = tmp_path / "metaobjects.config.yaml"
    assert "generators: [api-docs]" in cfg.read_text()
    assert main(["gen", "--config", str(cfg)]) == 0
    assert (tmp_path / "docs" / "api" / "python" / "README.md").is_file()


def test_init_never_overwrites_and_reports_what_it_kept(tmp_path: Path, capsys) -> None:
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("mine: true\n")
    assert main(["init", "--root", str(tmp_path)]) == 0
    assert cfg.read_text() == "mine: true\n"
    out = capsys.readouterr().out
    assert "kept metaobjects.config.yaml" in out
    assert (tmp_path / "metaobjects" / "meta.app.yaml").is_file()


def test_api_prefix_in_the_config_reaches_routers_and_docs(tmp_path: Path) -> None:
    assert main(["init", "--with-docs", "--root", str(tmp_path)]) == 0
    (tmp_path / "metaobjects" / "meta.app.yaml").write_text(
        "metadata:\n  package: app\n  children:\n"
        "    - object.entity:\n        name: Author\n        children:\n"
        "          - source.rdb: { table: authors }\n"
        "          - field.long: { name: id }\n"
        "          - identity.primary: { name: pk, fields: [id] }\n"
    )
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text(cfg.read_text().replace(
        "generators: []", "generators: [entity, filter-allowlist, service, routes]") + "apiPrefix: /v1\n")
    assert main(["gen", "--config", str(cfg)]) == 0
    assert 'APIRouter(prefix="/v1/authors"' in (tmp_path / "generated" / "app" / "author_router.py").read_text()
    assert "/v1/authors" in (tmp_path / "docs" / "api" / "python" / "app" / "Author.md").read_text()
    assert main(["verify", "--codegen", "--config", str(cfg)]) == 0


def test_api_prefix_must_be_empty_or_a_path(tmp_path: Path, capsys) -> None:
    assert main(["init", "--root", str(tmp_path)]) == 0
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text(cfg.read_text() + "apiPrefix: v1\n")
    assert main(["gen", "--config", str(cfg)]) != 0
    assert "apiPrefix" in capsys.readouterr().err


def test_api_prefix_with_a_quote_or_backslash_is_refused(tmp_path: Path, capsys) -> None:
    # The prefix is written into the generated router's source, so it may only hold path characters.
    assert main(["init", "--root", str(tmp_path)]) == 0
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text(cfg.read_text() + "apiPrefix: '/v1\"x'\n")
    assert main(["gen", "--config", str(cfg)]) != 0
    assert "apiPrefix" in capsys.readouterr().err


def _expected_init_config(port: str) -> dict:
    fixture_path = Path(__file__).resolve().parents[4] / "fixtures" / "init-config.json"
    spec = json.loads(fixture_path.read_text(encoding="utf-8"))
    expected = dict(spec["shared"])
    extra = spec.get("portSpecific", {}).get(port, {}).get("extra", {})
    assert not (set(expected) & set(extra)), f"portSpecific.{port}.extra overlaps shared keys"
    expected.update(extra)
    return expected


def test_init_writes_the_new_project_api_block_that_typescript_meta_init_writes(
    tmp_path: Path, capsys
) -> None:
    # Oracle: fixtures/init-config.json holds the shared .metaobjects/config.json settings
    # every port's init writes for a new project.
    assert main(["init", "--root", str(tmp_path)]) == 0
    assert "wrote .metaobjects/config.json" in capsys.readouterr().out
    neutral = read_neutral_config(tmp_path)
    assert neutral is not None
    assert neutral.api.pagination == ApiPagination(default_limit=50, max_limit=1000)
    assert neutral.api.guard == "required"
    assert neutral.api.guarded
    raw = json.loads((tmp_path / ".metaobjects" / "config.json").read_text())
    assert raw == _expected_init_config("python")
    # The scaffolded project passes its own verify command with these settings.
    assert main(["verify", "--config", str(tmp_path / "metaobjects.config.yaml")]) == 0
    # Under api.guard: required, routes requires service in the same run; without it gen refuses.
    (tmp_path / "metaobjects" / "meta.app.yaml").write_text(
        "metadata:\n  package: app\n  children:\n"
        "    - object.entity:\n        name: Author\n        children:\n"
        "          - source.rdb: { table: authors }\n"
        "          - field.long: { name: id }\n"
        "          - identity.primary: { name: pk, fields: [id] }\n"
    )
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text(cfg.read_text().replace(
        "generators: []", "generators: [entity, filter-allowlist, routes]"))
    assert main(["gen", "--config", str(cfg)]) != 0
    assert "service" in capsys.readouterr().err
    # Wiring service alongside routes succeeds and emits both policy and guarded router.
    cfg.write_text(cfg.read_text().replace(
        "[entity, filter-allowlist, routes]", "[entity, filter-allowlist, service, routes]"))
    assert main(["gen", "--config", str(cfg)]) == 0
    assert "def include(" in (tmp_path / "generated" / "app" / "author_router.py").read_text()
    assert "class AppPolicy" in (tmp_path / "generated" / "app" / "app_service.py").read_text()


def test_init_leaves_an_existing_neutral_config_alone(tmp_path: Path, capsys) -> None:
    neutral = tmp_path / ".metaobjects" / "config.json"
    neutral.parent.mkdir()
    neutral.write_text('{"schema_version": 1}\n')
    assert main(["init", "--root", str(tmp_path)]) == 0
    assert neutral.read_text() == '{"schema_version": 1}\n'
    assert "kept .metaobjects/config.json" in capsys.readouterr().out


def test_init_writes_the_agent_files_the_typescript_init_writes(tmp_path: Path) -> None:
    # Oracle: TypeScript `meta init` scaffolds the agent context alongside the project
    # scaffold — the always-on `.metaobjects/AGENTS.md`, the `metaobjects-*` skills, and the
    # root AGENTS.md / CLAUDE.md carrying the `@.metaobjects/AGENTS.md` import. Python init
    # writes the same files through the same `run_agent_docs` `metaobjects agent-docs` uses.
    assert main(["init", "--root", str(tmp_path)]) == 0
    assert (tmp_path / ".metaobjects" / "AGENTS.md").is_file()
    assert (tmp_path / ".metaobjects" / ".agent-context.json").is_file()
    assert list((tmp_path / ".claude" / "skills").glob("metaobjects-*/SKILL.md")), "no skills written"
    for name in ("AGENTS.md", "CLAUDE.md"):
        body = (tmp_path / name).read_text(encoding="utf-8")
        assert body.startswith("# Project memory")
        assert body.count("@.metaobjects/AGENTS.md") == 1


def test_init_keeps_an_existing_root_agents_md_and_wires_the_import(tmp_path: Path) -> None:
    (tmp_path / "AGENTS.md").write_text("# My project\n\nMy own rules live here.\n", encoding="utf-8")
    assert main(["init", "--root", str(tmp_path)]) == 0
    body = (tmp_path / "AGENTS.md").read_text(encoding="utf-8")
    assert "My own rules live here." in body
    assert body.count("@.metaobjects/AGENTS.md") == 1
    # A root AGENTS.md already exists: no further root file is created (as `meta init` does).
    assert not (tmp_path / "CLAUDE.md").exists()
    assert (tmp_path / ".metaobjects" / "AGENTS.md").is_file()


def test_init_keeps_the_stack_an_earlier_agent_docs_run_recorded(tmp_path: Path) -> None:
    # Oracle: init never destroys what a project already has, and `agent-docs` with no stack
    # flags keeps the recorded stack.
    assert main(["agent-docs", "--server", "java", "--client", "react", "--out", str(tmp_path)]) == 0
    manifest = tmp_path / ".metaobjects" / ".agent-context.json"
    skills = tmp_path / ".claude" / "skills"
    recorded = json.loads(manifest.read_text(encoding="utf-8"))
    files = sorted(p for p in skills.rglob("*") if p.is_file())
    assert main(["init", "--root", str(tmp_path)]) == 0
    assert json.loads(manifest.read_text(encoding="utf-8")) == recorded
    assert sorted(p for p in skills.rglob("*") if p.is_file()) == files
