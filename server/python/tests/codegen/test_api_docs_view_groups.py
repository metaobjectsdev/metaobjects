"""View groups in Python api-docs (per-unit pages and AGENT-API.md)."""
from __future__ import annotations

from pathlib import Path

from metaobjects import MetaDataLoader
from metaobjects.codegen.runtime.api_docs_builder import build_api_model
from metaobjects.codegen.runtime.api_docs_renderer import render_agent_api, render_unit_page
from metaobjects.loader.sources import FileSource


def _fixture(case: str, filename: str) -> Path:
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "fixtures" / "docs-page-conformance" / "cases" / case / "input" / filename
        if candidate.is_file():
            return candidate
    raise RuntimeError(f"fixture {case}/{filename} not found")


def _load_model(case: str, filename: str):
    res = MetaDataLoader(strict=True).load([FileSource(_fixture(case, filename))])
    assert not res.errors, res.errors
    return build_api_model(res.root, "shop")


def test_api_docs_list_written_inherited_replaced_and_extended_view_groups() -> None:
    model = _load_model("schema-view-groups", "meta.shop.json")
    units = {u.node: u for u in model.units}

    order_page = render_unit_page(units["Order"], None)
    assert "## View groups" in order_page
    assert "- `stamps` · views: `createdAt`, `updatedAt`" in order_page
    assert (
        "- `list` · views: `id`, `id.link`, `orderNumber`, `email`"
        " · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"
    ) in order_page
    assert (
        "- `create` · views: `id`, `orderNumber`, `customerId`, `email.entry`, `notes`, `secretToken`"
        " · accepts: `orderNumber`, `customerId`, `email`"
        " · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"
    ) in order_page
    assert (
        "- `update` · views: `orderNumber`, `email.entry`, `updatedAt`"
        " · accepts: `email`"
        " · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"
    ) in order_page
    assert "- `view` ·" not in order_page
    assert "- `choice` ·" not in order_page

    priority_page = render_unit_page(units["PriorityOrder"], None)
    assert (
        "- `update` · views: `email.entry`, `expediteCode`"
        " · accepts: `email`"
        " · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"
    ) in priority_page
    assert (
        "- `brief` · views: `id`, `id.link`, `orderNumber`, `email`"
        " · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"
    ) in priority_page

    tag_page = render_unit_page(units["Tag"], None)
    assert "## View groups" not in tag_page

    agent = render_agent_api(model)
    assert "View groups:" in agent
    assert (
        "- `update` · views: `orderNumber`, `email.entry`, `updatedAt`"
        " · accepts: `email`"
        " · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"
    ) in agent
    tag_section = agent[agent.index("## Tag") :]
    assert "View groups:" not in tag_section


def test_model_without_groups_emits_no_view_groups_section() -> None:
    model = _load_model("schema-model", "meta.fleet.json")
    for unit in model.units:
        assert "View groups" not in render_unit_page(unit, None)
    assert "View groups" not in render_agent_api(model)
