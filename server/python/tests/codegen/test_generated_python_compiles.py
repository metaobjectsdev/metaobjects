"""`gen` and `verify` refuse generated Python that does not compile.

The reported case: an owned ``EntityModelGenerator`` subclass written to the 1.1.x hook
contract returns members carrying their own four-space indent. The 1.3.0 code writer indents
members itself, so those members landed one level deeper than the rest, the module raised
``IndentationError`` on import, and both ``gen`` and ``verify`` exited 0 over it.

Two guards, each pinned here: the entity generator refuses a pre-indented member and names
the generator and the new contract; and every emitted ``.py`` is compiled before it is
written or compared, which catches malformed output the first guard does not describe.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from metaobjects.cli import main

WIDGET = {
    "metadata.root": {
        "package": "app::w",
        "children": [
            {
                "object.value": {
                    "name": "Widget",
                    "children": [{"field.string": {"name": "label", "@required": True}}],
                }
            }
        ],
    }
}

_GENERATOR = """
from metaobjects.codegen.generators.entity_model import EntityModelGenerator


class Strict(EntityModelGenerator):
    def _emit_field_lines(self, entity, imports, object_index, config=None):
        lines, uses = super()._emit_field_lines(entity, imports, object_index, config)
        return [{member!r}, *lines], uses


def strict():
    return Strict()
"""

# The 1.1.x contract: the member carries its own indent.
PRE_INDENTED = '    model_config = ConfigDict(extra="forbid")'
# No leading whitespace, so the writer accepts it, but it is not Python.
MALFORMED = "model_config = ConfigDict(extra="


@pytest.fixture
def project(tmp_path: Path):
    """A project whose one target runs an owned generator module, with the config dir on
    the import path the way `gen` puts it there. Yields a function writing the generator."""
    module = f"gens_{tmp_path.name.replace('-', '_')}"
    (tmp_path / "metaobjects").mkdir()
    (tmp_path / "metaobjects" / "meta.widget.json").write_text(json.dumps(WIDGET))
    (tmp_path / module).mkdir()
    (tmp_path / module / "__init__.py").write_text("")
    (tmp_path / "metaobjects.config.yaml").write_text(
        f"targets:\n  model:\n    outDir: out\n    generators: [{module}.strict:strict]\n"
    )

    def write(member: str) -> Path:
        (tmp_path / module / "strict.py").write_text(_GENERATOR.format(member=member))
        for name in [m for m in sys.modules if m == module or m.startswith(module + ".")]:
            del sys.modules[name]
        return tmp_path

    yield write
    for name in [m for m in sys.modules if m == module or m.startswith(module + ".")]:
        del sys.modules[name]
    if str(tmp_path) in sys.path:
        sys.path.remove(str(tmp_path))


def _run(root: Path, *args: str) -> int:
    return main([*args, "--config", str(root / "metaobjects.config.yaml")])


def test_gen_refuses_a_pre_indented_member_naming_the_generator(project, capsys) -> None:
    root = project(PRE_INDENTED)
    assert _run(root, "gen") == 1
    err = capsys.readouterr().err
    assert "ERR_WRITER_LEADING_WHITESPACE" in err
    assert ".strict.Strict" in err
    assert "_emit_field_lines" in err and "WITHOUT indentation" in err
    assert not (root / "out" / "Widget.py").exists()


def test_gen_refuses_emitted_python_that_does_not_compile(project, capsys) -> None:
    root = project(MALFORMED)
    assert _run(root, "gen") == 1
    err = capsys.readouterr().err
    assert "generated Python does not compile" in err
    assert "Widget.py" in err and "entity-model" in err
    assert not (root / "out" / "Widget.py").exists()


@pytest.mark.parametrize(
    "flags",
    [
        ["--codegen"],
        ["--codegen", "--full"],
        ["--codegen", "--require-implementers"],
    ],
)
@pytest.mark.parametrize("member", [PRE_INDENTED, MALFORMED])
def test_verify_fails_on_generated_python_that_does_not_compile(
    project, capsys, flags: list[str], member: str
) -> None:
    """A tree generated from a valid generator, then the generator turned malformed: the
    regeneration verify compares against does not compile, so verify fails rather than
    report the broken render "in sync"."""
    root = project('model_config = {"extra": "forbid"}')
    assert _run(root, "gen") == 0
    project(member)
    capsys.readouterr()
    assert _run(root, "verify", *flags) == 1
    out = capsys.readouterr()
    assert "in sync" not in out.out


# A member that compiles but carries what an object turned into text reads as.
STRINGIFIED = 'model_config = "x"  # [object Object]'


def test_gen_refuses_output_containing_a_stringified_object(project, capsys) -> None:
    root = project(STRINGIFIED)
    assert _run(root, "gen") == 1
    err = capsys.readouterr().err
    assert "ERR_GEN_STRINGIFIED_OBJECT" in err
    assert "Widget.py" in err and "entity-model" in err
    assert not (root / "out" / "Widget.py").exists()


def test_verify_fails_on_output_containing_a_stringified_object(project, capsys) -> None:
    root = project('model_config = {"extra": "forbid"}')
    assert _run(root, "gen") == 0
    project(STRINGIFIED)
    capsys.readouterr()
    assert _run(root, "verify", "--codegen") == 1
    assert "in sync" not in capsys.readouterr().out


def test_the_quoted_literal_is_allowed(project) -> None:
    root = project('model_config = {"extra": "forbid"}  # "[object Object]"')
    assert _run(root, "gen") == 0


PROSE = "Fixes the [object Object] label bug"


def test_text_a_model_string_carries_is_allowed(project) -> None:
    """The marker in output is the model's own prose when a model string carries it: an
    ``@description`` naming the symptom, copied into a comment, generates."""
    root = project(f'model_config = {{"extra": "forbid"}}  # {PROSE}')
    described = json.loads(json.dumps(WIDGET))
    described["metadata.root"]["children"][0]["object.value"]["@description"] = PROSE
    (root / "metaobjects" / "meta.widget.json").write_text(json.dumps(described))
    assert _run(root, "gen") == 0
    assert PROSE in (root / "out" / "Widget.py").read_text()


def test_the_refusal_says_no_model_string_carries_the_marker(project, capsys) -> None:
    root = project(STRINGIFIED)
    assert _run(root, "gen") == 1
    assert "which no string in the model carries" in capsys.readouterr().err
