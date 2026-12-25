"""FR-018 Unit 14 — Python M:N codegen unit tests.

Covers the build-time M:N descriptor resolution (``m2m_codegen``), the Pydantic
nested-collection emission (``entity_model``), and the FastAPI traversal route
emission (``router_generator``) for all three resolution modes: hetero, directed
self-join (``@sourceRefField``), and symmetric self-join (``@symmetric``).

The M:N corpus model (Post/Tag/PostTag + Person/Follow/Friendship) is loaded
from the shared api-contract fixture so the unit tests exercise the SAME metadata
the cross-port api-contract conformance does.
"""
from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path
from typing import Any, Callable
from unittest.mock import patch

import pytest

import metaobjects.core_types  # noqa: F401 — registers attr/relationship classes
from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generator import GenContext
from metaobjects.codegen.generators.entity_model import (
    EntityModelGenerator,
    render_entity_model,
)
from metaobjects.codegen.runtime.m2m_codegen import (
    M2mDescriptor,
    build_object_index,
    resolve_m2m_descriptors,
)
from tests.codegen.layout_helpers import one_line
from metaobjects.codegen.generators.router_generator import RouterGenerator, render_router
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.relationship.derive_m2m_fields import M2MDerivationError
from metaobjects.shared.base_types import TYPE_OBJECT


def _find_corpus_meta() -> Path:
    cur = Path(__file__).resolve()
    while cur != cur.parent:
        candidate = cur / "fixtures" / "api-contract-conformance" / "m2m" / "meta.json"
        if candidate.is_file():
            return candidate
        cur = cur.parent
    raise RuntimeError("Could not locate fixtures/api-contract-conformance/m2m/meta.json")


def _load_entities() -> dict[str, MetaObject]:
    meta = _find_corpus_meta()
    tmp = Path(tempfile.mkdtemp(prefix="m2m-meta-"))
    try:
        shutil.copy(meta, tmp / "meta.json")
        result = MetaDataLoader.from_directory(str(tmp))
        assert not result.errors, [f"{e.code}: {e.message}" for e in result.errors]
        return {
            c.name: c
            for c in result.root.children()
            if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
        }
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _load_entities_edited(edit: Callable[[dict[str, Any]], None]) -> dict[str, MetaObject]:
    """Load the same M:N corpus as :func:`_load_entities`, but through an
    in-memory copy of the JSON that *edit* mutates in place before it loads —
    for shapes (e.g. a junction with no ``source.rdb``) the checked-in fixture
    deliberately does not carry."""
    data = json.loads(_find_corpus_meta().read_text())
    edit(data)
    tmp = Path(tempfile.mkdtemp(prefix="m2m-meta-edited-"))
    try:
        (tmp / "meta.json").write_text(json.dumps(data))
        result = MetaDataLoader.from_directory(str(tmp))
        assert not result.errors, [f"{e.code}: {e.message}" for e in result.errors]
        return {
            c.name: c
            for c in result.root.children()
            if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
        }
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _drop_source(data: dict[str, Any], entity_name: str) -> None:
    for child in data["metadata.root"]["children"]:
        obj = child.get("object.entity")
        if obj is not None and obj.get("name") == entity_name:
            obj["children"] = [c for c in obj["children"] if "source.rdb" not in c]
            return
    raise AssertionError(f"fixture has no object.entity named {entity_name!r}")


def _dot_the_junction_references(data: dict[str, Any]) -> None:
    """Rewrite PostTag's two identity.reference @references from a bare entity
    name to the normative dotted ``Entity.field`` explicit-fields form (spec/
    metamodel/identity.json) naming the SAME target — a no-op semantically,
    proving only that the dotted spelling itself must not change resolution."""
    for child in data["metadata.root"]["children"]:
        obj = child.get("object.entity")
        if obj is None or obj.get("name") != "PostTag":
            continue
        for c in obj["children"]:
            ref = c.get("identity.reference")
            if ref is not None and ref.get("name") == "fkPost":
                ref["@references"] = "Post.id"
            if ref is not None and ref.get("name") == "fkTag":
                ref["@references"] = "Tag.id"
        return
    raise AssertionError("fixture has no object.entity named 'PostTag'")


_ENTITIES = _load_entities()
_INDEX = build_object_index(list(_ENTITIES.values()))


# ---------------------------------------------------------------------------
# Descriptor resolution — the three modes
# ---------------------------------------------------------------------------


def test_hetero_descriptor() -> None:
    # Post now also declares `reviewers` (FW-8's TPH-target M:N fixture, onto
    # MemberAccount) — key by relation name rather than assuming a single result.
    # column_naming="literal" is explicit here (ADR-0058 flipped the DEFAULT to
    # snake_case): this test is about FK-pairing derivation, not naming, and the
    # fixture field names (`postId`, ...) are the pre-existing expectation.
    descs = {
        d.relation_name: d
        for d in resolve_m2m_descriptors(_ENTITIES["Post"], _INDEX, column_naming="literal")
    }
    assert "tags" in descs
    d = descs["tags"]
    assert d.relation_name == "tags"
    assert d.target_entity == "Tag"
    assert d.source_plural == "posts"
    assert d.target_plural == "tags"
    assert d.junction_table == "post_tags"
    assert d.target_table == "tags"
    assert d.source_column == "postId"
    assert d.target_column == "tagId"
    assert d.target_pk_column == "id"
    assert d.symmetric is False


def test_directed_and_symmetric_descriptors() -> None:
    # column_naming="literal" explicit — see test_hetero_descriptor above.
    descs = {
        d.relation_name: d
        for d in resolve_m2m_descriptors(_ENTITIES["Person"], _INDEX, column_naming="literal")
    }
    assert set(descs) == {"following", "friends"}

    following = descs["following"]
    assert following.source_plural == "persons"  # entity name pluralized, NOT @table "people"
    assert following.junction_table == "follows"
    assert following.source_column == "followerId"  # @sourceRefField
    assert following.target_column == "followeeId"
    assert following.symmetric is False

    friends = descs["friends"]
    assert friends.junction_table == "friendships"
    assert friends.source_column == "personAId"  # declaration order
    assert friends.target_column == "personBId"
    assert friends.symmetric is True


def test_entity_without_m2m_has_no_descriptors() -> None:
    assert resolve_m2m_descriptors(_ENTITIES["Tag"], _INDEX) == []


# ---------------------------------------------------------------------------
# Pydantic nested collection (entity_model)
# ---------------------------------------------------------------------------


def test_pydantic_nested_collection_emitted() -> None:
    src = render_entity_model(_ENTITIES["Post"], _INDEX)
    assert "tags: list[Tag] = Field(default_factory=list)" in src
    assert "from .Tag import Tag" in src


def test_pydantic_nested_collection_default_is_a_factory_and_imports_field() -> None:
    for name in ("Post", "Person"):
        src = render_entity_model(_ENTITIES[name], _INDEX)
        assert "= []" not in src, src
        assert "from pydantic import" in src and "Field" in src.split("from pydantic import", 1)[1].split("\n", 1)[0], src


def test_pydantic_self_referential_collection() -> None:
    src = render_entity_model(_ENTITIES["Person"], _INDEX)
    # Self-join: the element type is the entity itself (forward ref string).
    assert 'following: list["Person"] = Field(default_factory=list)' in src
    assert 'friends: list["Person"] = Field(default_factory=list)' in src


# ---------------------------------------------------------------------------
# FastAPI traversal route (router_generator)
# ---------------------------------------------------------------------------


def test_router_emits_m2m_route_hetero() -> None:
    out = render_router(_ENTITIES["Post"], _INDEX)
    assert out is not None
    # GET /posts/{id}/tags traversal route mounted on the /api/posts router.
    assert '@router.get("/{post_id}/tags")' in out
    assert "def list_post_tags(" in out
    assert "find_related_tags" in out


def test_router_emits_m2m_routes_self_join() -> None:
    out = render_router(_ENTITIES["Person"], _INDEX)
    assert out is not None
    assert '@router.get("/{person_id}/following")' in out
    assert '@router.get("/{person_id}/friends")' in out
    assert "find_related_following" in out
    assert "find_related_friends" in out


def test_router_repository_protocol_declares_related_finders() -> None:
    out = render_router(_ENTITIES["Person"], _INDEX)
    assert out is not None
    flat = one_line(out)
    # The consumer seam grows a typed finder per M:N navigation.
    assert "def find_related_following(self, id: int, limit: int, offset: int) -> _list[Any]: ..." in flat
    assert "def find_related_friends(self, id: int, limit: int, offset: int) -> _list[Any]: ..." in flat


def test_router_without_object_index_is_crud_only() -> None:
    # Back-compat: render_router(entity) with no index emits CRUD only (no M:N).
    out = render_router(_ENTITIES["Post"])
    assert out is not None
    assert "/tags" not in out
    assert "find_related" not in out


def test_the_column_naming_strategy_reaches_the_junction_columns() -> None:
    """The one place this port derives a PHYSICAL column name, so the one place a
    column-naming strategy can be observed.

    Every assertion above runs at the ``literal`` default, where a junction FK column
    equals its field name — so all of them pass whether the strategy is applied or
    ignored, and none could tell the parameter was live. That blindness is how a dead
    ``GenConfig.column_naming`` shipped documented as this port's codegen lever: the
    strategy's pure function was gated, and nothing gated it reaching an OUTPUT.

    ``snake_case`` is chosen because ``postId`` → ``post_id`` differs from the field
    name, which ``literal`` cannot produce.
    """
    descs = {
        d.relation_name: d
        for d in resolve_m2m_descriptors(_ENTITIES["Post"], _INDEX, column_naming="snake_case")
    }
    d = descs["tags"]
    assert d.source_column == "post_id"
    assert d.target_column == "tag_id"
    # And the strategy must not leak into names that are not columns.
    assert d.junction_table == "post_tags"
    assert d.relation_name == "tags"


def test_an_unknown_strategy_is_refused_at_the_descriptor_too() -> None:
    # Fail loudly rather than fall back: a typo would otherwise bind junction SQL to
    # columns that do not exist and report success.
    with pytest.raises(ValueError, match="snake_case"):
        resolve_m2m_descriptors(_ENTITIES["Post"], _INDEX, column_naming="camelCase")


# ---------------------------------------------------------------------------
# Sourceless junction/target — loud, never fabricated (#248 doctrine extended
# to the M:N descriptor: DB participation derives from a declared source, so
# a junction/target with none cannot be joined to physically). The loader
# permits this shape (the one-primary-source pass skips objects with ZERO
# declared sources; the @through validation only requires the junction to be
# an object.entity with two identity.reference children — see
# validation_passes.py — never that it carry a source), so the descriptor
# resolver is where it must be caught.
# ---------------------------------------------------------------------------


def test_sourceless_through_junction_raises_loudly() -> None:
    """A @through junction declaring no source.rdb at all loads with zero
    errors (verified by _load_entities_edited's own assertion) — reproducing
    this session's finding that PostTag stripped of its source loads clean and
    a naive resolver fabricates the bare entity name "PostTag" as its physical
    table. The descriptor resolver must instead raise, naming the entity and
    what it lacks, rather than emit a junction_table nothing created."""
    entities = _load_entities_edited(lambda data: _drop_source(data, "PostTag"))
    index = build_object_index(list(entities.values()))
    with pytest.raises(M2MDerivationError, match=r'"PostTag".*no primary source'):
        resolve_m2m_descriptors(entities["Post"], index)


def test_sourceless_objectref_target_raises_loudly() -> None:
    """Same defect class on the OTHER side of the join: a @objectRef target
    with no declared source is equally unjoinable, and must be refused the
    same way as the junction case above."""
    entities = _load_entities_edited(lambda data: _drop_source(data, "Tag"))
    index = build_object_index(list(entities.values()))
    with pytest.raises(M2MDerivationError, match=r'"Tag".*no primary source'):
        resolve_m2m_descriptors(entities["Post"], index)


def test_sourced_junction_still_resolves_correctly() -> None:
    """Positive pairing for the two tests above: a normal, correctly-sourced
    junction/target (the checked-in fixture, untouched) must still produce the
    real physical table name — the fix must fail closed on the missing-source
    shape without breaking the working one. (Mirrors test_hetero_descriptor's
    junction_table assertion; kept as its own test so it survives independently
    of that test's other, unrelated assertions.)"""
    descs = {d.relation_name: d for d in resolve_m2m_descriptors(_ENTITIES["Post"], _INDEX)}
    assert descs["tags"].junction_table == "post_tags"
    assert descs["tags"].target_table == "tags"


def test_dotted_junction_reference_still_derives_m2m_fields() -> None:
    """#368 fallout, previously a parked KNOWN GAP: a junction's
    identity.reference may be authored with the dotted ``Entity.field`` /
    ``Entity.fieldA,fieldB`` explicit-fields form. Before the fix,
    ``_ref_target_entity`` compared the WHOLE @references value ("Post.id")
    against the bare entity name ("Post") and never matched, so
    resolve_m2m_descriptors raised M2MDerivationError for a junction that
    should resolve exactly like the bare-name fixture. This is the newly-
    correct behaviour: same shape, same descriptor, dotted spelling."""
    entities = _load_entities_edited(_dot_the_junction_references)
    index = build_object_index(list(entities.values()))
    # column_naming="literal" explicit — see test_hetero_descriptor above.
    descs = {
        d.relation_name: d
        for d in resolve_m2m_descriptors(entities["Post"], index, column_naming="literal")
    }
    d = descs["tags"]
    assert d.target_entity == "Tag"
    assert d.junction_table == "post_tags"
    assert d.target_table == "tags"
    assert d.source_column == "postId"
    assert d.target_column == "tagId"
    assert d.symmetric is False


# ---------------------------------------------------------------------------
# Column-naming strategy reaches the generator ENTRY POINTS — not just the
# pure `resolve_m2m_descriptors` function.
#
# `test_the_column_naming_strategy_reaches_the_junction_columns` above proves
# the resolver itself honours whatever strategy it is GIVEN. It does not prove
# that a real `meta gen`/`metaobjects gen --column-naming snake_case` run ever
# hands it that strategy: `RouterGenerator.generate(ctx)` and
# `EntityModelGenerator`'s `_emit_field_lines` both call
# `resolve_m2m_descriptors(entity, object_index)` with the column-naming
# argument omitted, so both silently resolved every M:N junction column under
# the port default (`literal`) regardless of `ctx.config.column_naming` — one
# run, two answers for the same column, exactly the class this module's own
# docstring says it exists to prevent.
#
# Neither generator's rendered TEXT exposes a junction FK column (both read
# only `.target_entity` / `.relation_name` off the descriptor), so the render
# output cannot distinguish a threaded strategy from a dropped one. These
# tests patch `resolve_m2m_descriptors` at the point each generator module
# calls it — a bare-name (module-global) call, so patching the module
# attribute intercepts it — and capture what it actually returns when driven
# through the real `generate(ctx)` entry point.
# ---------------------------------------------------------------------------


def _m2m_ctx(column_naming: str) -> GenContext:
    return GenContext(
        entities=list(_ENTITIES.values()),
        loaded_root=None,
        matches=lambda e: e.name == "Post",
        config=GenConfig(out_dir="", column_naming=column_naming),
        warn=lambda _msg: None,
    )


def _resolved_post_descriptor(spy_target: str, column_naming: str, run: Callable[[GenContext], object]) -> M2mDescriptor:
    captured: list[list[M2mDescriptor]] = []

    def _capturing(*args: Any, **kwargs: Any) -> list[M2mDescriptor]:
        result = resolve_m2m_descriptors(*args, **kwargs)
        captured.append(result)
        return result

    with patch(spy_target, side_effect=_capturing):
        run(_m2m_ctx(column_naming))

    assert captured, "expected at least one resolve_m2m_descriptors call, got none"
    # Post now also declares `reviewers` (FW-8's TPH-target M:N fixture) — key by
    # relation name and pick `tags` (the relation this helper's callers probe).
    per_call = []
    for call in captured:
        by_relation = {d.relation_name: d for d in call}
        assert "tags" in by_relation
        per_call.append(by_relation["tags"])
    # EVERY resolve site must agree. This used to assert exactly ONE call, which was a
    # bookkeeping assumption of the harness (so it could index captured[0]) rather than
    # a property under test — and it broke the moment a generator gained a second,
    # legitimate resolve site. Agreement is the property that actually matters: what
    # these tests exist to catch is a site that resolves under a DIFFERENT
    # column-naming strategy than the rest of the run, and two sites is precisely when
    # that becomes possible.
    assert all(d == per_call[0] for d in per_call), (
        "resolve_m2m_descriptors call sites disagree about the `tags` descriptor — "
        f"one of them is threading a different column-naming strategy: {per_call}"
    )
    return per_call[0]


def test_router_generate_threads_column_naming_from_config_snake_case() -> None:
    """The exact seam that was broken: `RouterGenerator.generate(ctx)` discarded
    its `GenContext` when calling `render_router`, so `ctx.config.column_naming`
    never reached `resolve_m2m_descriptors`. Under a `snake_case` run the
    junction FK column must resolve `post_id` — and the `literal` spelling
    (`postId`, what the bug always produced) must be gone."""
    d = _resolved_post_descriptor(
        "metaobjects.codegen.generators.router_generator.resolve_m2m_descriptors",
        "snake_case",
        lambda ctx: RouterGenerator().generate(ctx),
    )
    assert d.source_column == "post_id"
    assert d.source_column != "postId"


def test_router_generate_threads_column_naming_from_config_literal() -> None:
    """Paired positive arm: under `literal` (the port default) the same seam must
    still resolve `postId` — proving the fix threads whatever strategy the run
    configures, not that `snake_case` happens to be hardcoded in its place."""
    d = _resolved_post_descriptor(
        "metaobjects.codegen.generators.router_generator.resolve_m2m_descriptors",
        "literal",
        lambda ctx: RouterGenerator().generate(ctx),
    )
    assert d.source_column == "postId"
    assert d.source_column != "post_id"


def test_entity_model_generate_threads_column_naming_from_config_snake_case() -> None:
    """Same defect, second call site: `EntityModelGenerator`'s `_emit_field_lines`
    already had the run's `GenConfig` in scope (threaded for FR-019 @provided-enum
    resolution) and still called `resolve_m2m_descriptors(entity, object_index)`
    with no column-naming argument, so it disagreed with `RouterGenerator` (and
    with `names_generator.py`) about the SAME column within the SAME run."""
    d = _resolved_post_descriptor(
        "metaobjects.codegen.generators.entity_model.resolve_m2m_descriptors",
        "snake_case",
        lambda ctx: EntityModelGenerator().generate(ctx),
    )
    assert d.source_column == "post_id"
    assert d.source_column != "postId"


def test_entity_model_generate_threads_column_naming_from_config_literal() -> None:
    """Paired positive arm for the entity-model seam (see the router pair above)."""
    d = _resolved_post_descriptor(
        "metaobjects.codegen.generators.entity_model.resolve_m2m_descriptors",
        "literal",
        lambda ctx: EntityModelGenerator().generate(ctx),
    )
    assert d.source_column == "postId"
    assert d.source_column != "post_id"
