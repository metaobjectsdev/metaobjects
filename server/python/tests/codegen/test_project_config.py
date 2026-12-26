"""#267 — declarative config loader unit tests."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects.codegen.project_config import (
    CONFIG_FILENAME,
    DEFAULT_METADATA_DIR,
    DEFAULT_REQUIREMENT_WITNESS_MODULE,
    API_DOCS_KEYS,
    LEGACY_DOCS_KEY,
    DOTTED_MODULE_PATTERN,
    MODULE_SYMBOL_PATTERN,
    REQUIREMENT_TESTS_KEYS,
    REQUIREMENT_TEST_GRAIN_VALUES,
    TARGET_KEYS,
    TOP_LEVEL_KEYS,
    ConfigError,
    ProjectConfig,
    RequirementTestsConfig,
    TargetConfig,
    load_project_config,
)


def _write(tmp_path: Path, text: str, name: str = CONFIG_FILENAME) -> Path:
    p = tmp_path / name
    p.write_text(text, encoding="utf-8")
    return p


def test_minimal_targets_only_applies_defaults(tmp_path: Path) -> None:
    p = _write(
        tmp_path,
        """
        targets:
          models:
            outDir: pkg/generated
        """,
    )
    cfg = load_project_config(p)
    assert isinstance(cfg, ProjectConfig)
    assert cfg.metadata == DEFAULT_METADATA_DIR
    assert cfg.providers == []
    assert len(cfg.targets) == 1
    t = cfg.targets[0]
    assert t == TargetConfig(name="models", out_dir="pkg/generated", generators=None, entities=None)
    # metadata + outDir resolve relative to the config file's directory.
    assert cfg.metadata_dir() == str((tmp_path / DEFAULT_METADATA_DIR).resolve())
    assert cfg.out_dir_for(t) == str((tmp_path / "pkg/generated").resolve())


def test_full_config_parses(tmp_path: Path) -> None:
    p = _write(
        tmp_path,
        """
        metadata: ./meta
        providers: ["my_provider:provider", "other:make"]
        targets:
          models:
            outDir: pkg/models/generated
            generators: [entity]
            entities: [Program, Week]
          other:
            outDir: pkg/other/generated
            generators: [entity, routes]
        """,
    )
    cfg = load_project_config(p)
    assert cfg.metadata == "./meta"
    assert cfg.providers == ["my_provider:provider", "other:make"]
    assert [t.name for t in cfg.targets] == ["models", "other"]  # insertion order preserved
    assert cfg.target("models").entities == ["Program", "Week"]
    assert cfg.target("other").generators == ["entity", "routes"]
    assert cfg.target("nope") is None


def test_absolute_paths_are_not_reparented(tmp_path: Path) -> None:
    abs_out = tmp_path / "elsewhere"
    p = _write(
        tmp_path,
        f"""
        metadata: {abs_out}
        targets:
          t:
            outDir: {abs_out}
        """,
    )
    cfg = load_project_config(p)
    assert cfg.metadata_dir() == str(abs_out.resolve())
    assert cfg.out_dir_for(cfg.targets[0]) == str(abs_out.resolve())


def test_missing_file_raises(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="not found"):
        load_project_config(tmp_path / "nope.yaml")


def test_unreadable_non_utf8_config_raises_configerror_not_traceback(tmp_path: Path) -> None:
    """A non-UTF-8 config file must fail with a ConfigError ("cannot read"), not a
    raw UnicodeDecodeError escaping the ConfigError "no stack trace" contract."""
    p = tmp_path / CONFIG_FILENAME
    p.write_bytes(b"\xff\xfe\x00 targets: bad")
    with pytest.raises(ConfigError, match="cannot read"):
        load_project_config(p)


@pytest.mark.parametrize(
    "text, match",
    [
        ("[]", "must be a mapping"),
        ("metadata: 3\ntargets:\n  t:\n    outDir: x\n", "'metadata' must be a string"),
        ("targets: {}\n", "non-empty mapping"),
        ("providers: notalist\ntargets:\n  t:\n    outDir: x\n", "'providers'"),
        ("targets:\n  t: 5\n", "must be a mapping"),
        ("targets:\n  t:\n    generators: [entity]\n", "'outDir'"),
        ("targets:\n  t:\n    outDir: x\n    generators: 3\n", "'generators'"),
        ("targets:\n  t:\n    outDir: x\n    entities: [1, 2]\n", "'entities'"),
        (": : :\n", "invalid YAML"),
        ("", "empty"),
    ],
)
def test_invalid_config_raises_configerror(tmp_path: Path, text: str, match: str) -> None:
    p = _write(tmp_path, text)
    with pytest.raises(ConfigError, match=match):
        load_project_config(p)


def test_schema_file_is_valid_json_and_matches_shape(tmp_path: Path) -> None:
    schema_path = (
        Path(__file__).parents[2]
        / "src"
        / "metaobjects"
        / "codegen"
        / "metaobjects-config.schema.json"
    )
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    assert schema["type"] == "object"
    assert "targets" in schema["required"]
    props = schema["properties"]
    assert set(props) >= {"metadata", "providers", "targets"}
    target_props = schema["properties"]["targets"]["additionalProperties"]["properties"]
    assert set(target_props) == {"outDir", "generators", "entities", "templateSpec"}


# A key you write into the config and the loader silently drops is the failure class the
# 0.24.x line was cut to prevent — the tool reporting success for work it did not do.
# `metaobjects-config.schema.json` has ALWAYS declared `"additionalProperties": false`, at
# the top level and per target, so an editor validating against the shipped schema already
# rejects an unknown key. The loader — the thing that actually runs — accepted it and moved
# on, so the two disagreed and the permissive one won.
def test_an_unknown_top_level_key_is_refused_not_silently_dropped(tmp_path: Path) -> None:
    p = _write(
        tmp_path,
        """
        columnNamingStrategy: snake_case
        targets:
          models:
            outDir: out
        """,
    )
    # TypeScript's spelling of the key, which a polyglot adopter could copy across; this
    # file's key is `columnNaming`, and the refusal names it among the accepted ones.
    with pytest.raises(ConfigError, match="columnNamingStrategy"):
        load_project_config(p)


def test_the_refusal_names_what_is_accepted(tmp_path: Path) -> None:
    # Naming only the offender leaves the author guessing at the spelling; the fix for a
    # typo is the correct key, so the message has to carry it.
    p = _write(tmp_path, "metadta: model\ntargets:\n  m:\n    outDir: out\n")
    with pytest.raises(ConfigError, match="metadata"):
        load_project_config(p)


def test_an_unknown_per_target_key_is_refused(tmp_path: Path) -> None:
    p = _write(
        tmp_path,
        """
        targets:
          models:
            outDir: out
            columnNaming: snake_case
        """,
    )
    with pytest.raises(ConfigError, match="columnNaming"):
        load_project_config(p)


def test_libraries_is_accepted_and_is_not_mistaken_for_an_unknown_key(tmp_path: Path) -> None:
    # The refusal must not convict a key the loader has supported all along.
    p = _write(tmp_path, "libraries: []\ntargets:\n  m:\n    outDir: out\n")
    assert load_project_config(p).libraries == []


def test_schema_and_loader_accept_EXACTLY_the_same_keys(tmp_path: Path) -> None:
    """The gate that would have caught this, in BOTH directions.

    The existing shape test asserts ``set(props) >= {...}`` — a superset — so it could
    never see a key the loader accepts and the schema omits. ``libraries`` was exactly
    that: supported by the loader since the library-packages work, absent from the schema,
    so any editor validating a perfectly valid config against the shipped schema flagged
    it (the schema declares ``additionalProperties: false``). Compare EXACT sets, so a key
    added to either side without the other fails here.
    """
    schema_path = (
        Path(__file__).parents[2]
        / "src" / "metaobjects" / "codegen" / "metaobjects-config.schema.json"
    )
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    assert set(schema["properties"]) == set(TOP_LEVEL_KEYS)
    target_props = schema["properties"]["targets"]["additionalProperties"]["properties"]
    assert set(target_props) == set(TARGET_KEYS)
    # The `requirementTests` block is a third level with its own closed key set.
    block = schema["properties"]["requirementTests"]
    assert set(block["properties"]) == set(REQUIREMENT_TESTS_KEYS)
    assert block["additionalProperties"] is False
    assert block["properties"]["grain"]["enum"] == list(REQUIREMENT_TEST_GRAIN_VALUES)
    # So is the `apiDocs` block.
    api_docs = schema["properties"]["apiDocs"]
    assert set(api_docs["properties"]) == set(API_DOCS_KEYS)
    assert api_docs["additionalProperties"] is False
    # The 1.0 `docs` block is neither: the loader only records it, so gen can refuse it.
    assert LEGACY_DOCS_KEY not in schema["properties"]
    # Both levels must keep saying unknown keys are invalid — that claim is what the
    # loader now enforces.
    assert schema["additionalProperties"] is False
    assert schema["properties"]["targets"]["additionalProperties"]["additionalProperties"] is False


_TARGETS = "targets:\n  m:\n    outDir: out\n"


def test_requirement_tests_block_is_parsed_with_its_five_keys(tmp_path: Path) -> None:
    p = _write(
        tmp_path,
        "requirementTests:\n"
        "  witnessModule: app.witnesses\n"
        "  grain: member\n"
        "  renderer: codegen.requirement_renderer:render\n"
        "  filter: codegen.requirement_filter:include\n"
        "  warnUncovered: false\n" + _TARGETS,
    )
    assert load_project_config(p).requirement_tests == RequirementTestsConfig(
        witness_module="app.witnesses",
        grain="member",
        renderer="codegen.requirement_renderer:render",
        filter="codegen.requirement_filter:include",
        warn_uncovered=False,
    )


def test_no_requirement_tests_block_means_no_options(tmp_path: Path) -> None:
    assert load_project_config(_write(tmp_path, _TARGETS)).requirement_tests is None


def test_an_empty_requirement_tests_block_means_the_defaults(tmp_path: Path) -> None:
    p = _write(tmp_path, "requirementTests: {}\n" + _TARGETS)
    assert load_project_config(p).requirement_tests == RequirementTestsConfig()


@pytest.mark.parametrize(
    ("block", "message"),
    [
        ("  witnessmodule: x\n", "witnessmodule"),
        ("  grain: hybrid\n", "'grain' must be one of"),
        ("  warnUncovered: \"no\"\n", "'warnUncovered' must be a boolean"),
        ("  renderer: not_a_symbol\n", "'renderer' must be in 'module:symbol' form"),
        ("  filter: a:b:c\n", "'filter' must be in 'module:symbol' form"),
        ("  witnessModule: 3\n", "'witnessModule' must be a non-empty string"),
        ('  witnessModule: "a b"\n', "'witnessModule' must be a dotted module name"),
        ('  witnessModule: "x.1y"\n', "'witnessModule' must be a dotted module name"),
        ('  witnessModule: "tests.w\\n"\n', "'witnessModule' must be a dotted module name"),
        ('  renderer: "m:s\\n"\n', "'renderer' must be in 'module:symbol' form"),
        ('  filter: "m :s"\n', "'filter' must be in 'module:symbol' form"),
        ('  witnessModule: "x\\"; import os; \\""\n', "'witnessModule' must be a dotted module name"),
    ],
)
def test_a_bad_requirement_tests_block_is_refused(tmp_path: Path, block: str, message: str) -> None:
    p = _write(tmp_path, "requirementTests:\n" + block + _TARGETS)
    with pytest.raises(ConfigError, match=message):
        load_project_config(p)


def test_the_schema_and_the_loader_agree_on_the_witness_module_pattern_and_default() -> None:
    schema = json.loads(
        (Path(__file__).parents[2] / "src" / "metaobjects" / "codegen" / "metaobjects-config.schema.json")
        .read_text(encoding="utf-8")
    )
    witness = schema["properties"]["requirementTests"]["properties"]["witnessModule"]
    assert witness["pattern"] == DOTTED_MODULE_PATTERN
    assert witness["default"] == DEFAULT_REQUIREMENT_WITNESS_MODULE


def test_the_schema_and_the_loader_agree_on_the_module_symbol_pattern() -> None:
    schema = json.loads(
        (Path(__file__).parents[2] / "src" / "metaobjects" / "codegen" / "metaobjects-config.schema.json")
        .read_text(encoding="utf-8")
    )
    props = schema["properties"]["requirementTests"]["properties"]
    assert props["renderer"]["pattern"] == props["filter"]["pattern"] == MODULE_SYMBOL_PATTERN


def test_the_default_witness_module_is_spelled_once_and_every_consumer_agrees() -> None:
    from metaobjects.codegen.generator_registry import RequirementTestsOptions
    from metaobjects.codegen.generators.requirement_tests_generator import DEFAULT_WITNESS_MODULE

    assert DEFAULT_REQUIREMENT_WITNESS_MODULE == "tests.requirement_witnesses"
    assert RequirementTestsConfig().witness_module == DEFAULT_REQUIREMENT_WITNESS_MODULE
    assert RequirementTestsOptions().witness_module == DEFAULT_REQUIREMENT_WITNESS_MODULE
    assert DEFAULT_WITNESS_MODULE == DEFAULT_REQUIREMENT_WITNESS_MODULE


def test_the_loaders_grain_values_are_the_walks_grains() -> None:
    from metaobjects.codegen.requirement_walk import REQUIREMENT_TEST_GRAINS

    assert tuple(REQUIREMENT_TEST_GRAIN_VALUES) == tuple(REQUIREMENT_TEST_GRAINS)


def test_api_docs_block_is_parsed_with_its_three_keys(tmp_path: Path) -> None:
    p = _write(
        tmp_path,
        "apiDocs:\n  apiSubDir: reference/py\n  projectName: shop\n"
        "  modelBaseUrl: https://docs.example.com/model\n" + _TARGETS,
    )
    api_docs = load_project_config(p).api_docs
    assert api_docs is not None
    assert (api_docs.api_subdir, api_docs.project_name, api_docs.model_base_url) == (
        "reference/py", "shop", "https://docs.example.com/model",
    )


def test_api_docs_block_refuses_an_unknown_key(tmp_path: Path) -> None:
    p = _write(tmp_path, "apiDocs:\n  layout: flat\n" + _TARGETS)
    with pytest.raises(ConfigError, match="unknown key"):
        load_project_config(p)


def test_the_1_0_docs_block_is_recorded_not_refused(tmp_path: Path) -> None:
    """The loader records a 1.0 ``docs`` block rather than refusing it as an unknown key, so
    ``gen`` can refuse it with the line that says where documentation went."""
    p = _write(tmp_path, "docs:\n  generators: [codegen.x:y]\n" + _TARGETS)
    assert load_project_config(p).legacy_docs is True
    (tmp_path / "b").mkdir()
    assert load_project_config(_write(tmp_path / "b", _TARGETS)).legacy_docs is False


def test_template_spec_target_key_resolves_against_the_config_dir(tmp_path: Path) -> None:
    p = _write(tmp_path, "targets:\n  m:\n    outDir: out\n    templateSpec: spec.json\n")
    config = load_project_config(p)
    assert config.template_spec_for(config.targets[0]) == str((tmp_path / "spec.json").resolve())


def test_provided_enum_namespace_and_packages_parse(tmp_path: Path) -> None:
    p = _write(
        tmp_path,
        "providedEnumNamespace: acme_ext.shared\n"
        "providedEnumPackages:\n"
        "  acme::common: acme_ext.common\n"
        "  acme::geo: acme_ext.geo\n"
        + _TARGETS,
    )
    cfg = load_project_config(p)
    assert cfg.provided_enum_namespace == "acme_ext.shared"
    assert cfg.provided_enum_packages == {
        "acme::common": "acme_ext.common",
        "acme::geo": "acme_ext.geo",
    }


@pytest.mark.parametrize(
    ("header", "match"),
    [
        ("providedEnumNamespace: 123\n", "'providedEnumNamespace' must be a dotted Python module name"),
        ("providedEnumNamespace: \"bad module\"\n", "'providedEnumNamespace' must be a dotted Python module name"),
        ("providedEnumPackages: []\n", "'providedEnumPackages' must be a mapping"),
        ("providedEnumPackages:\n  acme::common: \"bad module\"\n", "providedEnumPackages"),
    ],
)
def test_bad_provided_enum_config_is_refused(tmp_path: Path, header: str, match: str) -> None:
    p = _write(tmp_path, header + _TARGETS)
    with pytest.raises(ConfigError, match=match):
        load_project_config(p)
