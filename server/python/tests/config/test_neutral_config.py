import json
import pytest
from pathlib import Path

from metaobjects.config.neutral_config import read_neutral_config
from metaobjects.errors import ErrorCode, ParseError
from metaobjects.rules_settings import RulesSettings


def _write_config(root: Path, payload: object) -> None:
    d = root / ".metaobjects"
    d.mkdir(parents=True, exist_ok=True)
    (d / "config.json").write_text(json.dumps(payload))


def test_absent_config_returns_none(tmp_path: Path) -> None:
    assert read_neutral_config(tmp_path) is None


def test_reads_sources(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": [{"path": "model"}]})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.sources == [{"path": "model"}]


def test_unknown_top_level_keys_are_ignored(tmp_path: Path) -> None:
    # The file carries TypeScript-owned keys this port must not model.
    _write_config(
        tmp_path,
        {
            "schema_version": 1,
            "sources": [{"path": "model"}],
            "pending_in_git": True,
            "confidence_thresholds": {"pending_promote": 0.8},
            "extract": {"metaignore": ".metaignore"},
            "migrate": {"dialect": "postgres"},
        },
    )
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.sources == [{"path": "model"}]


def test_absent_sources_key_yields_empty_list(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.sources == []


def test_malformed_json_raises_not_none(tmp_path: Path) -> None:
    d = tmp_path / ".metaobjects"
    d.mkdir(parents=True)
    (d / "config.json").write_text("{ not json")
    # A file that EXISTS but cannot be read must never look like no config at all.
    with pytest.raises(ParseError) as e:
        read_neutral_config(tmp_path)
    assert e.value.code == ErrorCode.ERR_COLLECTION_NOT_FOUND


def test_wrong_schema_version_raises(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 2, "sources": []})
    with pytest.raises(ParseError) as e:
        read_neutral_config(tmp_path)
    assert e.value.code == ErrorCode.ERR_COLLECTION_NOT_FOUND


def test_boolean_schema_version_raises(tmp_path: Path) -> None:
    # Python's `True == 1` is a language quirk the other three ports don't
    # share (Gson's `isNumber()` and System.Text.Json's `ValueKind` both
    # reject a JSON boolean outright) — a boolean must never satisfy the
    # `schema_version == 1` check.
    _write_config(tmp_path, {"schema_version": True, "sources": [{"path": "model"}]})
    with pytest.raises(ParseError) as e:
        read_neutral_config(tmp_path)
    assert e.value.code == ErrorCode.ERR_COLLECTION_NOT_FOUND


def test_null_sources_raises(tmp_path: Path) -> None:
    # A present `sources: null` is present-but-wrong-typed, same as a bare
    # object — it must not silently read as "absent" (see the shared
    # source-resolution-conformance corpus for the cross-port pin of this).
    _write_config(tmp_path, {"schema_version": 1, "sources": None})
    with pytest.raises(ParseError):
        read_neutral_config(tmp_path)


def test_whitespace_only_path_raises(tmp_path: Path) -> None:
    # Deliberately NOT gated by the shared cross-port corpus: the TS reference
    # (`config.ts`'s `z.string().min(1)`) rejects only a fully-empty path, not
    # a whitespace-only one, and the reference is out of scope to change here.
    # This port is stricter on this one edge case by design.
    _write_config(tmp_path, {"schema_version": 1, "sources": [{"path": "   "}]})
    with pytest.raises(ParseError):
        read_neutral_config(tmp_path)


def test_non_string_source_value_raises(tmp_path: Path) -> None:
    # A bare number must fail here, at the config-read boundary, rather than
    # reaching `Path()` downstream and raising an uncaught TypeError.
    _write_config(tmp_path, {"schema_version": 1, "sources": [{"path": 123}]})
    with pytest.raises(ParseError):
        read_neutral_config(tmp_path)


# FR-023 — `dependencies` (DESIGN §3.1). Read as part of the neutral subset,
# same as `sources`: every port reads it at every rung of the source ladder.


def test_dependencies_parse(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "dependencies": [{"name": "acme-common", "path": "../lib"}]})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.dependencies == [{"name": "acme-common", "path": "../lib"}]


@pytest.mark.parametrize(
    "spec",
    [
        {"name": "a", "maven": "com.acme:model", "version": "1.0.0"},
        {"name": "a", "maven": "com.acme:model", "version": "1.0.0", "dir": "shared"},
        {"name": "a", "nuget": "Acme.Model", "version": "1.0"},
    ],
)
def test_packaged_dependencies_parse(tmp_path: Path, spec: dict) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "dependencies": [spec]})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.dependencies == [spec]


def test_dependencies_absent_is_empty(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": []})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.dependencies == []


@pytest.mark.parametrize(
    "bad",
    [
        [{"name": "a", "path": "x", "npm": "y"}],
        [{"name": "a"}],
        [{"name": "Bad Name", "path": "x"}],
        [{"name": "a", "path": "x", "mode": "shared"}],
        [{"name": "a", "path": "x", "mode": "reference"}],
        [{"name": "a", "path": "x"}, {"name": "a", "npm": "y"}],
        [{"name": "a", "path": "x", "dir": "y"}],
        [{"name": "a", "path": "x", "pathh": "t"}],
        [{"name": "a", "maven": "com.acme:model"}],
        [{"name": "a", "nuget": "Acme.Model"}],
        [{"name": "a", "maven": "com.acme:model", "version": ""}],
        [{"name": "a", "maven": "com.acme:model", "nuget": "Acme.Model", "version": "1.0.0"}],
        [{"name": "a", "npm": "y", "version": "1.0.0"}],
        [{"name": "a", "nuget": "Acme.Model", "version": "1.0.0", "classifier": "x"}],
    ],
)
def test_dependencies_shape_errors(tmp_path: Path, bad: object) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "dependencies": bad})
    with pytest.raises(ParseError) as e:
        read_neutral_config(tmp_path)
    assert e.value.code == ErrorCode.ERR_COLLECTION_NOT_FOUND


# FR-043 §12 Q4 — `libraries` moved to this port-neutral file, beside
# `dependencies`: read at every rung of the source ladder, by every port.


def test_libraries_parse(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "libraries": ["iam", "iam/db"]})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.libraries == ["iam", "iam/db"]


def test_libraries_absent_is_empty(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": []})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert cfg.libraries == []


def test_libraries_shape_error(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "libraries": [1, 2]})
    with pytest.raises(ParseError) as e:
        read_neutral_config(tmp_path)
    assert e.value.code == ErrorCode.ERR_COLLECTION_NOT_FOUND


def test_unknown_library_token_raises_loudly(tmp_path: Path) -> None:
    """A typo'd token must never resolve silently — `library_sources()` itself skips
    an unrecognised token on purpose (for a programmatic caller), but a name a human
    typed into a config file is refused here with the tokens this build actually
    ships, or it resurfaces later as `ERR_UNRESOLVED_SUPER` against the adopter's own
    metadata — the wrong place to go looking."""
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "libraries": ["ai-trace"]})
    with pytest.raises(ParseError) as e:
        read_neutral_config(tmp_path)
    assert e.value.code == ErrorCode.ERR_UNKNOWN_LIBRARY
    assert "ai-trace" in str(e.value)


@pytest.mark.parametrize("enums", [{}, {"maxLength": 32}, {"maxLength": 32.0}, {"maxLength": 1e2}])
def test_an_enums_block_is_accepted_and_ignored(tmp_path: Path, enums: object) -> None:
    """A project shared with a port that sizes a string-stored enum's column has an `enums`
    block. This port sizes no column, so it reads nothing from the block, but accepts it."""
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "enums": enums})
    assert read_neutral_config(tmp_path) is not None


@pytest.mark.parametrize(
    "enums",
    [[], "32", {"maxLen": 32}, {"maxLength": 0}, {"maxLength": -1}, {"maxLength": 1.5}, {"maxLength": True}],
    ids=repr,
)
def test_a_malformed_enums_block_is_refused(tmp_path: Path, enums: object) -> None:
    _write_config(tmp_path, {"schema_version": 1, "sources": [], "enums": enums})
    with pytest.raises(ParseError) as e:
        read_neutral_config(tmp_path)
    assert e.value.code == ErrorCode.ERR_BAD_ATTR_VALUE


# ADR-0066 — the `rules` and `verify` blocks. Absent keys take their defaults; a mistake is refused.


def test_rules_settings_absent_are_defaults(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert (cfg.rules.permission_names, cfg.rules.lifecycle_create, cfg.rules.lifecycle_commands,
            cfg.rules.lifecycle_unreachable) == ("derive", "initial", "unclaimed", "warn")


def test_rules_settings_are_read(tmp_path: Path) -> None:
    _write_config(tmp_path, {
        "schema_version": 1,
        "rules": {"permissions": {"names": "require"}, "lifecycle": {"create": "any", "commands": "none"}},
        "verify": {"handEdits": "fail", "lifecycle": {"unreachable": "error"}},
    })
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    assert (cfg.rules.permission_names, cfg.rules.lifecycle_create, cfg.rules.lifecycle_commands,
            cfg.rules.lifecycle_unreachable) == ("require", "any", "none", "error")


@pytest.mark.parametrize("extra", [
    {"rules": {"permission": {"names": "advise"}}},
    {"rules": {"lifecycle": {"initial": "any"}}},
    {"rules": {"permissions": {"names": "strict"}}},
    {"rules": {"lifecycle": {"commands": True}}},
    {"rules": "advise"},
    {"verify": {"lifecycle": {"unreachable": "fail"}}},
    {"verify": {"lifecycles": {}}},
    {"verify": {"requirements": {"missing": "error"}}},
    {"verify": {"requirements": {"absent": "warn"}}},
    {"verify": {"requirements": "off"}},
    {"verify": {"handEdits": "warn"}},
])
def test_rules_settings_mistakes_are_refused(tmp_path: Path, extra: dict) -> None:
    _write_config(tmp_path, {"schema_version": 1, **extra})
    with pytest.raises(ParseError) as exc:
        read_neutral_config(tmp_path)
    assert exc.value.code == ErrorCode.ERR_BAD_ATTR_VALUE


def test_verify_requirements_missing_defaults_to_warn_and_is_read(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None and cfg.rules.requirements_missing == "warn"
    _write_config(tmp_path, {"schema_version": 1, "verify": {"requirements": {"missing": "off"}}})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None and cfg.rules.requirements_missing == "off"


def _requirements(tmp_path: Path, requirements: object) -> RulesSettings:
    _write_config(tmp_path, {"schema_version": 1, "verify": {"requirements": requirements}})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None
    return cfg.rules


def test_verify_requirements_levels_level_one_and_answered(tmp_path: Path) -> None:
    def read(requirements: object) -> tuple[str, int | None, tuple[str, ...]]:
        r = _requirements(tmp_path, requirements)
        return (r.requirements_levels, r.requirements_level_one, r.requirements_answered)

    assert read({}) == ("optional", None, ())
    assert read({"levels": "required", "levelOne": 1, "answered": ["acme::defaults"]}) == (
        "required", 1, ("acme::defaults",))
    assert read({"levelOne": 0, "answered": []}) == ("optional", 0, ())
    assert read({"levelOne": 2.0}) == ("optional", 2, ())


@pytest.mark.parametrize(("key", "value"), [
    ("levels", "yes"), ("levels", True),
    ("levelOne", -1), ("levelOne", 1.5), ("levelOne", "1"), ("levelOne", True), ("levelOne", None),
    ("answered", "acme::defaults"), ("answered", [""]), ("answered", [1]),
])
def test_a_wrong_verify_requirements_value_names_its_key(tmp_path: Path, key: str, value: object) -> None:
    with pytest.raises(ParseError, match=f"verify.requirements.{key}") as exc:
        _requirements(tmp_path, {key: value})
    assert exc.value.code == ErrorCode.ERR_BAD_ATTR_VALUE
