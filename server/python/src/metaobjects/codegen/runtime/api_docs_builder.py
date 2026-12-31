"""Builds the Python SDK api-surface IR (:class:`ApiModel`) from a loaded MetaRoot.

This is the ACCURATE-BY-CONSTRUCTION half of the api-docs pipeline: every
documented symbol name comes from the :mod:`metaobjects.apidocs.naming` seam (never
re-concatenated here — the SAME seam the real generators delegate to), and every
inclusion decision comes from an applies-predicate that REUSES the corresponding
generator's own gate helpers (``emits_instance_artifacts`` / ``primary_rdb_source``
+ source kind / ``resolve_payload_vo`` / format check / ``is_tph_subtype``) rather
than re-implementing the gate. The result is that what this builder documents ==
what the generators emit, by SHARING the single source of truth.

Per-category enumeration (mirrors the Java ``JavaApiModelBuilder`` / C#
``CSharpApiModelBuilder``, Python/Pydantic-flavored):

* Objects (``root.own_children()`` filtered to ``object.*``): each concrete object
  → a MODEL symbol. A writable-table entity adds DATA_ACCESS (the repository
  ``Protocol``) / REST (one per FastAPI route) / VALIDATION (Pydantic field
  constraints on the create/update shape) / FILTER (the allowlist). A value object
  → MODEL only. An abstract object / a TPH subtype yields no instance artifacts.
* Templates (EVERY subtype — ADR-0052): a resolvable ``@payloadRef`` gives the
  PAYLOAD record it renders outbound, plus RENDER for a ``template.output`` (the
  only subtype the render-helper generator emits for). A ``template.prompt``
  declaring ``@responseRef`` adds the INBOUND tier — the response PAYLOAD record,
  PROMPT (the response-format fragment) and EXTRACTOR, plus OUTPUT_PARSER unless
  the reply is XML, which gets no strict tier (ADR-0053).

An object that yields no symbols (e.g. an abstract object) produces NO unit at all
(never an empty unit).
"""
from __future__ import annotations

from metaobjects.apidocs import naming
from .api_docs_model import (
    ApiModel,
    ApiSymbol,
    ApiSymbolKind,
    ApiUnit,
    FieldShape,
)
from metaobjects.codegen import type_map
from metaobjects.codegen.config import DEFAULT_API_PREFIX, GenConfig
from metaobjects.codegen.model_walk import package_of
from metaobjects.codegen.import_path import OUTPUT_LAYOUT_FLAT, ModuleScope, import_line
from .m2m_codegen import (
    build_object_index,
    resolve_m2m_descriptors,
)
from metaobjects.codegen.generators.find_inbound import is_xml, response_shape
from metaobjects.codegen.value_objects import (
    bound_payload_vo,
    is_field_required,
    is_provided_value_object,
    provided_value_object_module,
)
from metaobjects.codegen.instance_artifacts import (
    has_composite_key,
    has_item_route,
    is_abstract,
    is_served_report,
)
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.field.field_input import takes_input
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_SUBTYPE_ENTITY,
    OBJECT_SUBTYPE_REPORT,
)
from metaobjects.meta.presentation.screens.group_views import group_views
from metaobjects.meta.presentation.screens.screens_constants import (
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
    GROUP_SUBTYPE_VIEWS,
)
from metaobjects.shared.base_types import TYPE_GROUP, TYPE_VALIDATOR
from metaobjects.meta.core.reporting.report_read_model import report_read_model
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.template import template_constants as tc
from metaobjects.shared.base_types import TYPE_OBJECT, TYPE_TEMPLATE

from .shared_predicates import emits_writable_router, is_read_only_routed


# ---------------------------------------------------------------------------
# Applies-predicates — each REUSES the matching generator's own gate helpers, so
# inclusion can never drift from emission. (The Python generators gate inline;
# these mirror that gate exactly via the shared helpers.)
# ---------------------------------------------------------------------------


def _payload_resolves(tmpl: MetaData, root: MetaData) -> MetaObject | None:
    """The payload VO a template resolves to (``@payloadRef`` → ``object.value``),
    or ``None`` — the shared gate for payload / render / prompt / parser / extractor."""
    payload_ref = tmpl.get_meta_attr(tc.TEMPLATE_ATTR_PAYLOAD_REF)  # ADR-0039: template attr resolves via extends (not origin; templates CAN extend)
    if not isinstance(payload_ref, str) or not payload_ref:
        return None
    return bound_payload_vo(tmpl, tc.TEMPLATE_ATTR_PAYLOAD_REF)


def _is_email_kind(tmpl: MetaData) -> bool:
    kind = tmpl.get_meta_attr(tc.TEMPLATE_ATTR_KIND)  # ADR-0039: template attr resolves via extends (not origin; templates CAN extend)
    return isinstance(kind, str) and kind.lower() == tc.TEMPLATE_KIND_EMAIL


# ---------------------------------------------------------------------------
# Builder.
# ---------------------------------------------------------------------------


class PythonApiModelBuilder:
    """Builds the :class:`ApiModel` SDK-surface IR from a loaded ``MetaRoot``."""

    def __init__(
        self,
        api_prefix: str = DEFAULT_API_PREFIX,
        output_layout: str = OUTPUT_LAYOUT_FLAT,
        config: GenConfig | None = None,
    ) -> None:
        #: The path the documented routes mount under (``apiPrefix``; ``""`` = at the root).
        self.api_prefix = api_prefix
        #: The run's output layout: the import lines name the module where it lives.
        self.output_layout = output_layout
        #: Optional run config for resolving ``@provided`` value object import modules.
        self._config = config

    def _imp(self, node: MetaData, module: str, *names: str) -> str:
        """``from .<dir>.<module> import <names>`` for a module generated for *node*, relative
        to the generated package's root (or its configured external module for a ``@provided``
        value object)."""
        if is_provided_value_object(node) and module == node.name and self._config is not None:
            return import_line(provided_value_object_module(node, self._config), *names)
        return import_line(
            ModuleScope(self.output_layout, "").sibling(package_of(node), module), *names
        )

    def build(self, root: MetaData, project: str) -> ApiModel:
        objects = [
            # ADR-0039 sanctioned own: top-level scan on the loader ROOT (never extended, own == effective)
            c
            for c in root.own_children()
            if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
        ]
        object_index = build_object_index(objects)

        units: list[ApiUnit] = []
        for obj in objects:
            # FR-044: a served report (Table A) has a generated read API, documented from
            # its read model (its derived fields); every other report has no output.
            if obj.sub_type == OBJECT_SUBTYPE_REPORT:
                unit = (
                    self._build_report_unit(obj, root) if is_served_report(obj) else None
                )
                if unit is not None:
                    units.append(unit)
                continue
            unit = self._build_object_unit(obj, root, object_index)
            if unit is not None:
                units.append(unit)

        # Templates: ADR-0052 — EVERY template subtype gets a unit, not just
        # template.output. A template.prompt carries a @payloadRef record and, when it
        # declares @responseRef, the whole inbound tier — all of it generated, so all
        # of it documentable.
        # ADR-0039 sanctioned own: top-level scan on the loader ROOT (never extended, own == effective)
        for tmpl in root.own_children():
            if tmpl.type == TYPE_TEMPLATE:
                units.append(self._build_template_unit(tmpl, root))

        return ApiModel(project, units)

    # ----- objects -----------------------------------------------------------

    def _build_object_unit(
        self, obj: MetaObject, root: MetaData, object_index: dict[str, MetaObject]
    ) -> ApiUnit | None:
        if is_provided_value_object(obj):
            return None
        entity = obj.sub_type == OBJECT_SUBTYPE_ENTITY
        module = naming.snake_case(obj.name)
        unit_kind = "entity" if entity else "value"
        symbols: list[ApiSymbol] = []

        # MODEL — only for concrete objects (an abstract object cannot be
        # instantiated → documented ⊆ generated). A value object → MODEL only.
        if not is_abstract(obj):
            model = naming.model_class_name(obj)
            symbols.append(
                ApiSymbol(
                    name=model,
                    kind=ApiSymbolKind.MODEL,
                    module=self._imp(obj, obj.name, naming.model_class_name(obj)),
                    signature=f"class {model}(BaseModel)",
                    usage=(
                        "the Pydantic v2 entity model"
                        if entity
                        else "the Pydantic v2 value-object model"
                    ),
                )
            )

        if entity and emits_writable_router(obj):
            # VALIDATION — the Pydantic field constraints carried on the model
            # (required / max-length / range / pattern). Names the model class.
            model = naming.model_class_name(obj)
            symbols.append(
                ApiSymbol(
                    name=model,
                    kind=ApiSymbolKind.VALIDATION,
                    module=self._imp(obj, obj.name, naming.model_class_name(obj)),
                    signature=f"class {model}(BaseModel)",
                    usage="Pydantic field validation on the create/update shape",
                    fields=self._model_fields(obj),
                )
            )

            # DATA_ACCESS — the consumer-implemented repository ``Protocol`` seam.
            repo = naming.repository_class_name(obj.name)
            symbols.append(
                ApiSymbol(
                    name=repo,
                    kind=ApiSymbolKind.DATA_ACCESS,
                    module=self._imp(obj, naming.router_module_name(obj.name), repo),
                    signature=f"class {repo}(Protocol)",
                    usage="data access — the repository Protocol the consumer implements",
                    returns="list / Optional / bool",
                )
            )

            # REST — one symbol per FastAPI route the router registers.
            self._add_rest_symbols(symbols, obj, module, root, object_index)

            # FILTER — the per-entity sort/filter allowlist.
            fields_const = naming.filter_fields_const(obj.name)
            symbols.append(
                ApiSymbol(
                    name=fields_const,
                    kind=ApiSymbolKind.FILTER,
                    module=self._imp(
                        obj, naming.filter_allowlist_module_name(obj.name), fields_const
                    ),
                    signature=f"{fields_const}: frozenset[str]",
                    usage="the filterable-field + filter-operator allowlist",
                )
            )

        elif is_read_only_routed(obj):
            # A view-backed projection: the read-only router and its allowlist, no writes.
            symbols.extend(self._read_only_symbols(obj))

        if not symbols:
            return None
        return ApiUnit(
            obj.name,
            package_of(obj),
            unit_kind,
            symbols,
            view_groups=_view_group_lines(obj),
        )

    def _build_report_unit(self, obj: MetaObject, root: MetaData) -> ApiUnit:
        """The unit for a SERVED report (FR-044 Table G): the row model plus the read-only
        surface its router mounts (:meth:`_read_only_symbols`). Nothing else is generated
        for it: no item route, no write verb, no validation model. Built over the
        report's read model so the names are the generators'."""
        model_obj = report_read_model(obj, root)  # type: ignore[arg-type]
        model = naming.model_class_name(model_obj)
        symbols = [
            ApiSymbol(
                name=model,
                kind=ApiSymbolKind.MODEL,
                module=self._imp(model_obj, model_obj.name, model),
                signature=f"class {model}(BaseModel)",
                usage="the Pydantic v2 report row model",
            ),
            *self._read_only_symbols(model_obj),
        ]
        return ApiUnit(
            obj.name,
            package_of(obj),
            "report",
            symbols,
            view_groups=_view_group_lines(obj),
        )

    def _read_only_symbols(self, obj: MetaObject) -> list[ApiSymbol]:
        """What the READ-ONLY router (``is_read_only_routed``) actually mounts and emits,
        and nothing more: the repository seam, ``GET`` list, ``GET`` by id ONLY when
        :func:`has_item_route`, and the filter allowlist. The collection ``POST`` and the
        item-verb refusals are 405s, not endpoints, so no write verb is documented;
        a keyless object has no item route and its seam no ``find_by_id``."""
        router_module = naming.router_module_name(obj.name)
        base_path = f"{self.api_prefix}/" + naming.collection_segment(obj)
        repo = naming.repository_class_name(obj.name)
        fields_const = naming.filter_fields_const(obj.name)
        item = has_item_route(obj)

        def rest(verb_path: str, usage: str) -> ApiSymbol:
            return ApiSymbol(
                name=verb_path,
                kind=ApiSymbolKind.REST,
                module=f"# {router_module}.py — FastAPI APIRouter",
                signature=verb_path,
                usage=usage,
            )

        symbols = [
            ApiSymbol(
                name=repo,
                kind=ApiSymbolKind.DATA_ACCESS,
                module=self._imp(obj, router_module, repo),
                signature=f"class {repo}(Protocol)",
                usage="data access — the read-only repository Protocol the consumer implements",
                returns="list / count / Optional" if item else "list / count",
            ),
            rest("GET " + base_path, "list with pagination / sort / filters"),
        ]
        if item:
            symbols.append(
                rest("GET " + base_path + "/{" + naming.pk_param(obj.name) + "}", "fetch one by id")
            )
        symbols.append(
            ApiSymbol(
                name=fields_const,
                kind=ApiSymbolKind.FILTER,
                module=self._imp(
                    obj, naming.filter_allowlist_module_name(obj.name), fields_const
                ),
                signature=f"{fields_const}: frozenset[str]",
                usage="the filterable-field + filter-operator allowlist",
            )
        )
        return symbols

    def _add_rest_symbols(
        self,
        symbols: list[ApiSymbol],
        entity: MetaObject,
        module: str,
        root: MetaData,
        object_index: dict[str, MetaObject],
    ) -> None:
        router_module = naming.router_module_name(entity.name)
        base_path = f"{self.api_prefix}/" + naming.collection_segment(entity)
        # The router registers the item routes with a per-entity path param
        # (`/{<entity>_id}`, e.g. `/{customer_id}`) — document that exact name, not
        # a generic `{id}`, so the docs match the generated FastAPI routes.
        pk = naming.pk_param(entity.name)
        item = base_path + "/{" + pk + "}"

        def add(verb_path: str, usage: str) -> None:
            symbols.append(
                ApiSymbol(
                    name=verb_path,
                    kind=ApiSymbolKind.REST,
                    module=f"# {router_module}.py — FastAPI APIRouter",
                    signature=verb_path,
                    usage=usage,
                )
            )

        from metaobjects.meta.core.object.append_only import is_append_only

        has_item = not has_composite_key(entity)
        # The router registers GET list, POST create, and (for single-column keys) GET/PATCH/PUT/DELETE item.
        add("GET " + base_path, "list with pagination / sort / filters")
        if has_item:
            add("GET " + item, "fetch one by id")
        add("POST " + base_path, "create")
        if has_item and not is_append_only(entity, root):
            add("PATCH " + item, "update")
            add("PUT " + item, "update (PUT alias)")
            add("DELETE " + item, "delete")

        # M:N traversal — GET /<source-plural>/{id}/<relation> (single-column keys only).
        if has_item:
            for d in resolve_m2m_descriptors(entity, object_index, skip_composite_source=True):
                target_name = d.target_entity
                add(
                    "GET " + base_path + "/{" + pk + "}/" + d.relation_name,
                    f"M:N traversal — the related {target_name} rows",
                )

    # ----- templates ---------------------------------------------------------

    def _build_template_unit(self, tmpl: MetaData, root: MetaData) -> ApiUnit:
        name = tmpl.name
        module = naming.snake_case(name)
        symbols: list[ApiSymbol] = []
        payload_vo = _payload_resolves(tmpl, root)

        if payload_vo is not None:
            # PAYLOAD — the shape this template RENDERS. ADR-0056: it IS the @payloadRef
            # value object's own model, emitted by the entity generator.
            payload_class = naming.model_class_name(payload_vo)
            symbols.append(
                ApiSymbol(
                    name=payload_class,
                    kind=ApiSymbolKind.PAYLOAD,
                    module=self._imp(payload_vo, payload_vo.name, payload_class),
                    signature=f"class {payload_class}(BaseModel)",
                    usage="the typed payload projection bound to the template",
                    fields=self._payload_fields(payload_vo),
                )
            )

            # RENDER — the typed render helper wrapping the render engine. OUTBOUND
            # ONLY: render_helper_generator emits for a template.output alone, so
            # documenting it for a prompt would name a function never generated.
            if tmpl.sub_type == tc.TEMPLATE_SUBTYPE_OUTPUT:
                render_fn = naming.render_helper_fn(name)
                symbols.append(
                    ApiSymbol(
                        name=render_fn,
                        kind=ApiSymbolKind.RENDER,
                        module=self._imp(tmpl, f"{module}_render_helper", render_fn),
                        signature=f"def {render_fn}(payload: {payload_class}, provider)",
                        usage="renders the output template against a typed payload",
                        returns="EmailDocument" if _is_email_kind(tmpl) else "str",
                    )
                )

        # ADR-0052 — the INBOUND symbols belong to a RESPONDING template.prompt, never
        # to an output, and the gate is @responseRef PRESENCE rather than a format
        # value. Shares `response_shape` with the generators, so the docs can never
        # claim a symbol codegen suppressed.
        inbound = response_shape(tmpl)
        if inbound is not None:
            # The RESPONSE shape the parser actually returns — the @responseRef value
            # object's own model (ADR-0056). Documented once: when the prompt renders and
            # parses the SAME value object, the model above already is it.
            response_class = naming.model_class_name(inbound.vo)
            if payload_vo is None or inbound.vo.resolution_key() != payload_vo.resolution_key():
                symbols.append(
                    ApiSymbol(
                        name=response_class,
                        kind=ApiSymbolKind.PAYLOAD,
                        module=self._imp(inbound.vo, inbound.vo.name, response_class),
                        signature=f"class {response_class}(BaseModel)",
                        usage="the typed response shape a model reply is parsed into",
                        fields=self._payload_fields(inbound.vo),
                    )
                )

            # OUTPUT_PARSER — the strict ``parse_*``. ADR-0053: JSON-only, so an XML
            # reply gets no strict tier and documenting one would name a missing fn.
            if not is_xml(inbound.format):
                parse_fn = naming.output_parser_fn(name)
                symbols.append(
                    ApiSymbol(
                        name=parse_fn,
                        kind=ApiSymbolKind.OUTPUT_PARSER,
                        module=self._imp(tmpl, f"{module}_response_parser", parse_fn),
                        signature=f"def {parse_fn}(text)",
                        usage="parses a model reply back into the typed response shape",
                        returns=response_class,
                    )
                )

            prompt_fn = naming.output_prompt_fn(name)
            symbols.append(
                ApiSymbol(
                    name=prompt_fn,
                    kind=ApiSymbolKind.PROMPT,
                    module=self._imp(tmpl, f"{module}_response_format", prompt_fn),
                    signature=f"def {prompt_fn}(overrides=None)",
                    usage="builds the response-format prompt fragment",
                    returns="str",
                )
            )
            extract_fn = naming.extractor_fn(name)
            symbols.append(
                ApiSymbol(
                    name=extract_fn,
                    kind=ApiSymbolKind.EXTRACTOR,
                    module=self._imp(tmpl, f"{module}_extractor", extract_fn),
                    signature=f"def {extract_fn}(root, text, opts=None)",
                    usage="extracts the strict typed response from dirty model output",
                    returns=response_class,
                )
            )

        return ApiUnit(name, package_of(tmpl), "template", symbols)

    # ----- field shapes -------------------------------------------------------

    def _model_fields(self, entity: MetaObject) -> list[FieldShape]:
        """The entity's documented scalar/enum field shapes — one row per field the
        Pydantic model maps (object-typed fields are owned-type navs, not a scalar
        documented shape). Types via ``type_map.py_type_for``; required = own
        ``@required`` is the boolean ``True`` (the same boundary the model uses)."""
        rows: list[FieldShape] = []
        for f in entity.fields():
            if not isinstance(f, MetaField):
                continue
            if f.sub_type == fc.FIELD_SUBTYPE_OBJECT:
                continue
            type_expr = type_map.py_type_for(f).expr
            note = None
            if f.sub_type == fc.FIELD_SUBTYPE_ENUM:
                values = type_map.effective_enum_values(f)
                if values:
                    note = "allowed: " + " | ".join(values)
            note = _with_json_name(f, note)
            required = f.get_meta_attr(fc.FIELD_ATTR_REQUIRED) is True  # ADR-0039: resolving (@required may be inherited)
            rows.append(FieldShape(f.name, type_expr, optional=not required, note=note))
        return rows

    def _payload_fields(self, vo: MetaObject) -> list[FieldShape]:
        """The payload model's documented field shapes — one row per field of the
        value object, with optionality from ``is_field_required`` (the boundary the
        value object's model draws between ``T`` and ``T | None``)."""
        rows: list[FieldShape] = []
        for f in vo.fields():
            if not isinstance(f, MetaField):
                continue
            type_expr = type_map.py_type_for(f).expr
            rows.append(
                FieldShape(
                    f.name, type_expr, optional=not is_field_required(f),
                    note=_with_json_name(f, None),
                )
            )
        return rows


def _with_json_name(field: MetaField, note: str | None) -> str | None:
    """*note*, saying also what a request and a response call *field* when that is not its
    model name (``@jsonName``)."""
    if field.effective_json_name == field.name:
        return note
    said = f"JSON name `{field.effective_json_name}`"
    return said if note is None else f"{said}; {note}"


def _view_group_lines(obj: MetaObject) -> list[str]:
    """One compact line per declared or inherited ``group.views`` on *obj*."""
    groups = [
        c for c in obj.children() if c.type == TYPE_GROUP and c.sub_type == GROUP_SUBTYPE_VIEWS
    ]
    if not groups:
        return []
    out: list[str] = []
    for g in groups:
        entries = group_views(obj, g.name)
        views_part = ", ".join(f"`{e.text}`" for e in entries) if entries else "none"
        parts = [f"`{g.name}`", f"views: {views_part}"]

        if g.name in (GROUP_NAME_CREATE, GROUP_NAME_UPDATE):
            mode = "create" if g.name == GROUP_NAME_CREATE else "update"
            discriminator = obj.get_meta_attr("discriminator")
            from metaobjects.meta.core.object.append_only import is_append_only

            append_only = is_append_only(obj)
            accepted: list[str] = []
            seen: set[str] = set()
            for e in entries:
                if e.field is None or e.field.name in seen:
                    continue
                if mode == "update" and append_only:
                    continue
                if mode == "update" and isinstance(discriminator, str) and discriminator == e.field.name:
                    continue
                write_denied = (
                    e.field.get_meta_attr(fc.FIELD_ATTR_FORM_EXCLUDE) is True
                    or is_credential_field(e.field)
                )
                if takes_input(e.field, mode, obj) and not write_denied:
                    seen.add(e.field.name)
                    accepted.append(e.field.name)
            accepted_part = ", ".join(f"`{fn}`" for fn in accepted) if accepted else "none"
            parts.append(f"accepts: {accepted_part}")

        validator_items: list[str] = []
        seen_views: set[str] = set()
        for e in entries:
            if e.view is None:
                continue
            view_ref = f"{e.field.name}.{e.view.name}" if e.field is not None and e.view.name else e.text
            if view_ref in seen_views:
                continue
            validators = [c for c in e.view.children() if c.type == TYPE_VALIDATOR]
            if not validators:
                continue
            seen_views.add(view_ref)
            v_list = ", ".join(
                f"`{val.name}` `validator.{val.sub_type}`"
                if val.name
                else f"`validator.{val.sub_type}`"
                for val in validators
            )
            validator_items.append(f"`{view_ref}` ({v_list})")
        if validator_items:
            parts.append(f"view validators: {', '.join(validator_items)}")

        out.append(" · ".join(parts))
    return out


def build_api_model(root: MetaData, project: str) -> ApiModel:
    """Module-level convenience: build the Python SDK api-surface IR."""
    return PythonApiModelBuilder().build(root, project)
