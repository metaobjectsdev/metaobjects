"""The MODEL-ONLY ``agent/schema.md``: the rows layer and the page data, read off the docs view.

Mirrors the TypeScript ``docs-view-pages.ts`` (``schemaRowsFromView`` and
``agentSchemaPageDataFromView``, the ``physical: false`` page). The docs view's ``storage``
section (``metaobjects.docs_view_storage``) holds the tables and views the model declares,
named by this port's own naming helpers (design call 17 of ``fixtures/docs-page-conformance/``);
the relationships and enums are read from the members of the nodes it links. The page carries
no SQL type, default, index, check, constraint name or referential action: the model cannot
know them.

Rows and page data are plain dicts so they compare as JSON values against the corpus.
"""
from __future__ import annotations

import re
from typing import Any, Callable

from .docs_requirements import GENERATED_MARKER

AGENT_SCHEMA_PAGE_REF = "agent/schema.md"

_TYPE_OBJECT = "object"
_TYPE_FIELD = "field"
_TYPE_GROUP = "group"
_TYPE_IDENTITY = "identity"
_TYPE_ORIGIN = "origin"
_TYPE_RELATIONSHIP = "relationship"
_TYPE_VALIDATOR = "validator"
_TYPE_VIEW = "view"
_KIND_REPORT = "object.report"
_SUBTYPE_ENUM = "enum"
_SUBTYPE_PRIMARY = "primary"
_SUBTYPE_PROJECTION = "projection"
_SUBTYPE_VIEWS = "views"
_SUBTYPE_PASSWORD = "password"

Json = dict[str, Any]


def row_key(name: str, schema: str) -> str:
    """The key ``declaredBy`` uses: what a page heading prints, without the backticks."""
    return name if schema == "" else f"{schema}.{name}"


# --- the rows layer, read off the view's storage ---------------------------------------


def schema_rows(view: Json) -> Json:
    """The rows layer of the model-only schema page: tables and views as the view's storage
    lists them (sorted by name), a table's columns and keys in declaration order, and
    ``declaredBy`` (each table or view -> the declaring object)."""
    storage = view["storage"]
    declared: list[tuple[str, str]] = []
    tables: list[Json] = []
    for t in storage["tables"]:
        declared.append((row_key(t["name"], t["schema"]), t["declaredBy"]["id"]))
        table: Json = {"name": t["name"]}
        if t["schema"] != "":
            table["schema"] = t["schema"]
        if t["description"] != "":
            table["description"] = t["description"]
        table["primaryKey"] = t["primaryKey"]
        table["columns"] = [
            {
                "name": c["name"],
                "nullable": c["nullable"],
                **({"identity": c["identity"]} if c["identity"] != "" else {}),
                **({"description": c["description"]} if c["description"] != "" else {}),
            }
            for c in t["columns"]
        ]
        table["foreignKeys"] = [
            {"columns": f["columns"], "refTable": f["refTable"], "refColumns": f["refColumns"]}
            for f in t["foreignKeys"]
        ]
        tables.append(table)
    views: list[Json] = []
    for v in storage["views"]:
        declared.append((row_key(v["name"], v["schema"]), v["declaredBy"]["id"]))
        views.append({"name": v["name"], **({"schema": v["schema"]} if v["schema"] != "" else {})})
    declared.sort(key=lambda kv: kv[0].encode("utf-16-be"))
    return {"tables": tables, "views": views, "declaredBy": dict(declared)}


# --- the page, from the view ----------------------------------------------------------


def _md_cell_free(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _cols(names: list[str]) -> str:
    return "—" if not names else ", ".join(f"`{c}`" for c in names)


def _key_cell(table: Json, column: str) -> str:
    roles: list[str] = []
    if column in table["primaryKey"]:
        roles.append("PK (composite)" if len(table["primaryKey"]) > 1 else "PK")
    fk = next((f for f in table["foreignKeys"] if column in f["columns"]), None)
    if fk is not None:
        roles.append(f"FK → `{fk['refTable']}`")
    return " · ".join(roles)


def _members_by_id(view: Json) -> dict[str, Json]:
    """Every member of every node, by id."""
    out: dict[str, Json] = {}

    def visit(m: Json) -> None:
        out[m["id"]] = m
        for g in m["memberGroups"]:
            for c in g["members"]:
                visit(c)

    for n in view["nodes"]:
        for g in n["memberGroups"]:
            for m in g["members"]:
                visit(m)
    return out


def _direct_members(n: Json, type_: str) -> list[Json]:
    return next((g["members"] for g in n["memberGroups"] if g["type"] == type_), [])


def _attr_value(attrs: list[Json], name: str) -> Any:
    return next((a["value"] for a in attrs if a["name"] == name), None)


def _attr_text(attrs: list[Json], name: str) -> str | None:
    """A string attribute as a page prints it: a resolved reference by its link's label (what
    the author wrote, relative to the model: ``Owner.name``), anything else as its text."""
    a = next((x for x in attrs if x["name"] == name), None)
    if a is None or not isinstance(a["value"], str):
        return None
    first = a["values"][0] if a["values"] else None
    link = first.get("link") if first is not None else None
    text = link["label"] if link is not None and not link["unresolved"] else a["value"]
    return None if text == "" else text


def _lineage_of(field: Json | None) -> str | None:
    """The lineage text of a view column, from its field's ``origin.*`` member."""
    origins = [] if field is None else _direct_members(field, _TYPE_ORIGIN)
    if not origins:
        return None
    origin = origins[0]

    def t(name: str) -> str | None:
        return _attr_text(origin["attrs"], name)

    sub = origin["subType"]
    via = t("via")
    via_part = "" if via is None else f" via `{via}`"
    if sub == "passthrough":
        return f"passthrough from `{t('from') or '?'}`" + via_part
    if sub == "aggregate":
        of = t("of")
        return f"`{t('agg') or '?'}`" + ("" if of is None else f" of `{of}`") + via_part
    if sub == "first":
        of, order = t("of"), t("orderBy")
        return "first" + ("" if of is None else f" `{of}`") + via_part + ("" if order is None else f" ordered by `{order}`")
    if sub == "computed":
        return "computed from a declared `@expr`"
    return f"`origin.{sub}`"


def _cardinality_phrase(cardinality: Any, through: str | None) -> str:
    if cardinality == "many":
        return "many-to-many" if through is not None else "one-to-many"
    if cardinality == "one":
        return "many-to-one"
    return "cardinality not declared"


def _field_accepts_save_from_view(node: Json, field: Json, mode: str) -> bool:
    if node["subType"] == _SUBTYPE_PROJECTION:
        return False
    if mode == "update" and _attr_value(node["attrs"], "appendOnly") is True:
        return False
    if _direct_members(field, _TYPE_ORIGIN):
        return False
    auto_set = _attr_value(field["attrs"], "autoSet")
    if auto_set in ("onCreate", "onUpdate"):
        return False
    mut = _attr_value(field["attrs"], "mutability")
    if mut == "readOnly":
        return False
    if mode == "update" and mut == "writeOnce":
        return False
    if _attr_value(field["attrs"], "formExclude") is True:
        return False
    if _attr_value(field["attrs"], "secret") is True:
        return False
    if any(v["subType"] == _SUBTYPE_PASSWORD for v in _direct_members(field, _TYPE_VIEW)):
        return False
    if mode == "update" and _attr_value(node["attrs"], "discriminator") == field["name"]:
        return False

    primary = next(
        (i for i in _direct_members(node, _TYPE_IDENTITY) if i["subType"] == _SUBTYPE_PRIMARY),
        None,
    )
    if primary is not None:
        raw_fields = _attr_value(primary["attrs"], "fields")
        if isinstance(raw_fields, list):
            pk_fields = [str(x) for x in raw_fields]
        elif isinstance(raw_fields, str):
            pk_fields = [raw_fields]
        else:
            pk_fields = []
        if field["name"] in pk_fields:
            gen = _attr_value(primary["attrs"], "generation")
            if gen in ("increment", "uuid"):
                return False
            if mode == "update":
                return False
    return True


def _view_group_lines_for_node(node: Json) -> list[str]:
    groups = [g for g in _direct_members(node, _TYPE_GROUP) if g["subType"] == _SUBTYPE_VIEWS]
    if not groups:
        return []
    field_map = {f["name"]: f for f in _direct_members(node, _TYPE_FIELD)}
    out: list[str] = []

    for g in groups:
        group_name = g["name"]
        raw = _attr_value(g["attrs"], "views")
        texts = [v for v in raw if isinstance(v, str)] if isinstance(raw, list) else []
        entries: list[tuple[str, Json | None, Json | None]] = []
        for text in texts:
            if "." not in text:
                f = field_map.get(text)
                views = _direct_members(f, _TYPE_VIEW) if f is not None else []
                entries.append((text, f, views[0] if views else None))
            else:
                dot = text.index(".")
                fn, vn = text[:dot], text[dot + 1 :]
                if not fn or not vn or "." in vn:
                    entries.append((text, None, None))
                else:
                    f = field_map.get(fn)
                    v = (
                        next((x for x in _direct_members(f, _TYPE_VIEW) if x["name"] == vn), None)
                        if f is not None
                        else None
                    )
                    entries.append((text, f, v))

        views_part = ", ".join(f"`{t}`" for t, _, _ in entries) if entries else "none"
        parts = [f"`{node['id']}.{group_name}`", f"views: {views_part}"]

        if group_name in ("create", "update"):
            accepted: list[str] = []
            seen: set[str] = set()
            for _, f, _ in entries:
                if f is None or f["name"] in seen:
                    continue
                if _field_accepts_save_from_view(node, f, group_name):
                    seen.add(f["name"])
                    accepted.append(f["name"])
            accepted_part = ", ".join(f"`{fn}`" for fn in accepted) if accepted else "none"
            parts.append(f"accepts: {accepted_part}")

        validator_items: list[str] = []
        seen_views: set[str] = set()
        for text, f, v in entries:
            if v is None:
                continue
            vname = v["name"]
            view_ref = f"{f['name']}.{vname}" if f is not None and vname else text
            if view_ref in seen_views:
                continue
            validators = _direct_members(v, _TYPE_VALIDATOR)
            if not validators:
                continue
            seen_views.add(view_ref)
            v_list = ", ".join(
                f"`{val['name']}` `validator.{val['subType']}`"
                if val["name"]
                else f"`validator.{val['subType']}`"
                for val in validators
            )
            validator_items.append(f"`{view_ref}` ({v_list})")
        if validator_items:
            parts.append(f"view validators: {', '.join(validator_items)}")

        out.append(" · ".join(parts))
    return out


def agent_schema_page_data(
    view: Json, has_migrate: bool = False, in_scope: Callable[[str], bool] | None = None
) -> Json | None:
    """The data ``agent/schema.md.mustache`` renders (``physical: false``), built from the docs
    view alone. ``has_migrate``: the project chose a ``meta migrate`` dialect
    (``metaobjects.config.neutral_config.chose_migrate_dialect``). ``None`` when the model
    declares no table and no view: no page. ``in_scope`` keeps only the project's own objects
    (``None`` keeps every object): a dependency's object is not the project's schema."""

    def scoped(node_id: str) -> bool:
        return in_scope is None or in_scope(node_id)

    tables = [t for t in view["storage"]["tables"] if scoped(t["declaredBy"]["id"])]
    views = [v for v in view["storage"]["views"] if scoped(v["declaredBy"]["id"])]
    if not tables and not views:
        return None
    members = _members_by_id(view)
    by_order = sorted(view["nodes"], key=lambda n: n["order"])

    table_data: list[Json] = []
    for t in tables:
        described = [c for c in t["columns"] if c["description"] != ""]
        fks = [f"{_cols(f['columns'])} → `{f['refTable']}`({_cols(f['refColumns'])})" for f in t["foreignKeys"]]
        entry: Json = {"heading": f"`{row_key(t['name'], t['schema'])}`", "tableDeclaredBy": t["declaredBy"]["id"]}
        if t["description"] != "":
            entry["tableDescription"] = _md_cell_free(t["description"])
        entry["columns"] = [
            {
                "name": c["name"],
                "fieldCell": "" if c["field"] is None else f"`{members[c['field']['id']]['name']}`",
                "declaredCell": "" if c["field"] is None else f"`{c['field']['kind']}`",
                "sqlTypeCell": "",
                "nullCell": "yes" if c["nullable"] else "no",
                "defaultCell": "",
                "keyCell": _key_cell(t, c["name"]),
            }
            for c in t["columns"]
        ]
        entry.update(
            hasDescribed=len(described) > 0,
            described=[{"name": c["name"], "text": _md_cell_free(c["description"])} for c in described],
            hasIndexes=False,
            indexes=[],
            hasForeignKeys=len(fks) > 0,
            foreignKeys=fks,
            hasChecks=False,
            checks=[],
        )
        table_data.append(entry)

    view_data: list[Json] = []
    for v in views:
        lineage: list[Json] = []
        for c in v["columns"]:
            text = _lineage_of(None if c["field"] is None else members.get(c["field"]["id"]))
            if text is not None:
                lineage.append({"column": c["name"], "text": text})
        view_data.append({
            "heading": f"`{row_key(v['name'], v['schema'])}`",
            "viewDeclaredBy": v["declaredBy"]["id"],
            "hasLineage": len(lineage) > 0,
            "lineage": lineage,
        })

    # Every relationship as written, in declaration order of its object.
    relationships: list[str] = []
    for n in by_order:
        if n["type"] != _TYPE_OBJECT or not scoped(n["id"]):
            continue
        for rel in _direct_members(n, _TYPE_RELATIONSHIP):
            through = _attr_text(rel["attrs"], "through")
            on_delete = _attr_text(rel["attrs"], "onDelete")
            target = _attr_text(rel["attrs"], "objectRef")
            parts = [f"`{n['id']}.{rel['name']}`", f"`{rel['subType']}`"]
            parts.append(f"{_cardinality_phrase(_attr_value(rel['attrs'], 'cardinality'), through)} → `{target if target is not None else '?'}`")
            if through is not None:
                parts.append(f"through `{through}`")
            if on_delete is not None:
                parts.append(f"on delete `{on_delete}`")
            relationships.append(" · ".join(parts))

    # Every enum field of a table-backed object, in declaration order of its object.
    table_backed = {o["id"] for t in tables for o in t["objects"]}
    enums: list[Json] = []
    for n in by_order:
        if n["id"] not in table_backed:
            continue
        for f in _direct_members(n, _TYPE_FIELD):
            if f["subType"] != _SUBTYPE_ENUM:
                continue
            values = _attr_value(f["attrs"], "values")
            names = [str(x) for x in values] if isinstance(values, list) else []
            if not names:
                continue
            int_map = _attr_value(f["attrs"], "intValueMap")
            if isinstance(int_map, dict):
                storage = "int-backed (" + ", ".join(f"{m}={int_map.get(m)}" for m in names) + ")"
            else:
                storage = "string-backed"
            enums.append({
                "field": f"{n['id']}.{f['name']}",
                "members": ", ".join(f"`{m}`" for m in names),
                "storage": storage,
            })

    view_groups: list[str] = []
    for n in by_order:
        if n["type"] != _TYPE_OBJECT or n.get("abstract") is True or not scoped(n["id"]):
            continue
        view_groups.extend(_view_group_lines_for_node(n))

    any_description = any(t["description"] != "" or any(c["description"] != "" for c in t["columns"]) for t in tables)
    data: Json = {
        "generatedMarker": GENERATED_MARKER,
        "physical": False,
        "dialect": "",
        "descriptionNudge": not any_description and len(tables) > 0,
        "hasMigrate": has_migrate,
        "hasTables": len(table_data) > 0,
        "tables": table_data,
        "hasViews": len(view_data) > 0,
        "hasReportView": any(o["kind"] == _KIND_REPORT for v in views for o in v["objects"]),
        "views": view_data,
        "hasRelationships": len(relationships) > 0,
        "relationships": relationships,
        "hasEnums": len(enums) > 0,
        "enums": enums,
    }
    if view_groups:
        data["hasViewGroups"] = True
        data["viewGroups"] = view_groups
    return data
