"""The public REST route-surface helper for people writing their own generators.

A generator author who emits anything route-shaped (a client, an OpenAPI doc, a
custom router) needs to know WHERE an entity is served and WHICH verbs it answers.
That knowledge used to mean reaching into the router generator's internals or the
api-docs builder's private methods — both of which already compute exactly this, but
neither exports it for an owned copy to import.

:func:`route_surface` is that export: one entity in, the four facts out (the
collection path with the prefix, the item path, the id field, the verbs). It is a
THIN COMPOSITION of the code that already works the routes out — :func:`emits_router`
and its siblings for the gate, :func:`collection_segment` / :func:`pk_param` for the
paths, :func:`has_item_route` for the item route, :func:`primary_key_fields` for the id
field — so it can never drift from what the generated router actually serves, and it
walks no routes of its own.

Mirrors the TypeScript ``api-surface`` decomposition (``servedPath`` +
``itemRouteField`` + ``hasItemRoute``) folded into one call, because TypeScript has no
single ``restSurface`` to match; this shape is Python's.

The router remains the runtime authority for the GENERATED code (``routes-file`` and
its siblings compose the same paths into emitted FastAPI); this is the documentation /
owned-generator side mirroring them, exactly as ``servedPath`` is for TypeScript.
"""

from __future__ import annotations

from dataclasses import dataclass

from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import OBJECT_SUBTYPE_REPORT

from ..apidocs import naming
from .config import DEFAULT_API_PREFIX
from .instance_artifacts import has_composite_key, has_item_route, is_served_report
from .model_walk import primary_key_fields
from .runtime.shared_predicates import emits_writable_router, is_read_only_routed

#: The verbs a WRITABLE router registers, in the order the router mounts them: the
#: collection GET (list) and POST (create), then the item GET / PATCH / PUT / DELETE.
#: PATCH and PUT share a handler but are two registered routes, as in the router.
_WRITABLE_VERBS: tuple[str, ...] = ("GET", "POST", "PATCH", "PUT", "DELETE")
_WRITABLE_COLLECTION_VERBS: tuple[str, ...] = ("GET", "POST")

#: The verbs a READ-ONLY router registers: the collection GET (list) and, when the
#: object has an item route, the item GET. The write verbs are 405 refusals, not
#: endpoints, so they are not part of the served surface.
_READ_ONLY_VERBS: tuple[str, ...] = ("GET",)


@dataclass(frozen=True)
class RouteSurface:
    """The web routes one entity is served at.

    - ``collection``: the collection path WITH the api prefix (e.g. ``/api/authors``).
    - ``item``: the item path (e.g. ``/api/authors/{author_id}``), or ``None`` when the
      entity has no item route (a keyless read-only object; a report). The path parameter
      is the router's ``pk_param`` (``<entity-snake>_id``), not the raw id field.
    - ``id_field``: the field the item routes address a row by — the first component of
      the primary identity (e.g. ``id``, or ``code`` for a projection keyed on it), or
      ``None`` when the entity declares no primary identity. This is the field a by-id
      lookup reads, NOT the path-parameter spelling (which ``item`` already carries).
    - ``verbs``: the HTTP verbs the router serves, in mount order.
    """

    collection: str
    item: str | None
    id_field: str | None
    verbs: tuple[str, ...]


def route_surface(
    entity: MetaObject, api_prefix: str = DEFAULT_API_PREFIX
) -> RouteSurface | None:
    """The :class:`RouteSurface` *entity* is served at, or ``None`` when it is served by
    no router at all.

    ``None`` — the same answer the router generator and the api-docs builder give for an
    object they emit nothing for: an abstract type, an entity with no ``source.rdb``, a
    table/function source, a table-per-hierarchy subtype (its CRUD is folded into its
    base's routes, so it has no surface of its own), or a report that is not served (see
    :func:`is_served_report`). A served report answers the same for its declared node and
    its read model: the read-only collection, with no item route.

    *api_prefix* is where the generated routes mount (``metaobjects.config.yaml``'s
    ``apiPrefix``, default ``/api``). It is baked into the collection path here exactly
    as codegen bakes it into the emitted routes — a client's base URL is a separate,
    deployment-time concern (see the ``baseUrl`` provider in the web client).

    Reuses the predicates and naming the router and the api-docs generator already use
    (:mod:`shared_predicates`, :mod:`apidocs.naming`, :mod:`instance_artifacts`,
    :mod:`model_walk`); it composes them rather than recomputing a path, so a surface it
    returns is byte-for-byte the surface the generated router serves.
    """
    if entity.sub_type == OBJECT_SUBTYPE_REPORT and not is_served_report(entity):
        return None
    prefix = api_prefix.rstrip("/")
    if emits_writable_router(entity):
        collection = f"{prefix}/{naming.collection_segment(entity)}"
        if has_composite_key(entity):
            return RouteSurface(
                collection=collection,
                item=None,
                id_field=None,
                verbs=_WRITABLE_COLLECTION_VERBS,
            )
        return RouteSurface(
            collection=collection,
            item=f"{collection}/{{{naming.pk_param(entity.name)}}}",
            id_field=_id_field(entity),
            verbs=_WRITABLE_VERBS,
        )
    if is_read_only_routed(entity):
        # The read-only router mounts the collection GET always and the item GET only
        # when the object has an item route (a declared primary identity); the write
        # verbs are 405 refusals, so they are not part of the served surface.
        collection = f"{prefix}/{_collection_segment(entity)}"
        item = (
            f"{collection}/{{{naming.pk_param(entity.name)}}}"
            if has_item_route(entity)
            else None
        )
        return RouteSurface(
            collection=collection,
            item=item,
            id_field=_id_field(entity),
            verbs=_READ_ONLY_VERBS,
        )
    return None


def _collection_segment(entity: MetaObject) -> str:
    """The segment the router serves *entity* under.

    A report is routed from its read model (:func:`report_read_model`), a detached copy
    that carries neither the report's own ``@collectionName`` nor a root to read
    ``naming.collections`` from, so the router names it by the default rule over the
    report's name. Read the declared node's attribute or the root's pluralizer here and
    the helper names a path the router does not serve (``SalesByMonth`` with
    ``@collectionName: MonthlySales`` is served at ``sales_by_months``, not
    ``monthly_sales``). Every other object is routed as declared.
    """
    if entity.sub_type == OBJECT_SUBTYPE_REPORT:
        return naming.collection_segment_of(entity.name)
    return naming.collection_segment(entity)


def _id_field(entity: MetaObject) -> str | None:
    """The field item routes address a row by: the single component of the primary
    identity, resolved (so an inherited identity counts — ADR-0039), or ``None`` when
    the entity declares none or a composite key."""
    fields = primary_key_fields(entity)
    return fields[0] if len(fields) == 1 else None