"""Engine selection and the Jinja render path's runtime behaviour (ADR-0061).

What a Jinja template renders to and what the check reports are pinned by the shared
corpora (``test_jinja_conformance.py``); this file covers the selection rules around them.
Mirrors ``server/typescript/packages/render/test/jinja-engine.test.ts``.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import pytest

from metaobjects.render import (
    ERR_TEMPLATE_ENGINE_UNSUPPORTED,
    ERR_TEMPLATE_SYNTAX,
    ERR_VAR_NOT_ON_PAYLOAD,
    FilesystemProvider,
    InMemoryProvider,
    PayloadField,
    engine_for_extension,
    template_engine_of,
    verify,
)
from metaobjects.render.renderer import RenderError, RenderRequest, render


@pytest.fixture
def root(tmp_path: Path) -> Path:
    p = tmp_path / "p"
    p.mkdir()
    (p / "both.mustache").write_text("M {{name}}")
    (p / "both.jinja").write_text("J {{ name }}")
    (p / "only.j2").write_text("{% for t in tags %}{{ t }}{% if not loop.last %},{% endif %}{% endfor %}")
    (p / "plain.mustache").write_text("{{name}}")
    (p / "inc.jinja").write_text('{% include "p/part" %}!')
    (p / "part.jinja2").write_text("<{{ name }}>")
    (p / "mix-m.mustache").write_text("{{> p/only}}")
    (p / "mix-j.jinja").write_text('{% include "p/plain" %}')
    return tmp_path


def test_extension_selects_engine() -> None:
    assert engine_for_extension(".jinja") == "jinja"
    assert engine_for_extension(".J2") == "jinja"
    assert engine_for_extension(".jinja2") == "jinja"
    assert engine_for_extension(".mustache") == "mustache"
    assert engine_for_extension(".txt") == "mustache"


def test_filesystem_provider_prefers_mustache_and_reports_engine(root: Path) -> None:
    fs = FilesystemProvider(root)
    assert fs.resolve("p/both") == "M {{name}}"
    assert fs.engine_of("p/both") == "mustache"
    assert fs.engine_of("p/only") == "jinja"
    assert fs.engine_of("p/missing") is None


def test_engine_follows_the_matched_extension_not_a_symlink_target(root: Path) -> None:
    shared = root / "shared"
    shared.mkdir()
    (shared / "welcome.txt").write_text("{{ name | upper }}")
    (shared / "plain.j2").write_text("{{name}}")
    (root / "p" / "welcome.jinja").symlink_to(shared / "welcome.txt")
    (root / "p" / "linked.mustache").symlink_to(shared / "plain.j2")
    fs = FilesystemProvider(root)
    assert fs.engine_of("p/welcome") == "jinja"
    assert fs.engine_of("p/linked") == "mustache"


def test_explicit_extension_reads_only_that_extension(root: Path) -> None:
    fs = FilesystemProvider(root, extension=".jinja")
    assert fs.resolve("p/both") == "J {{ name }}"
    assert fs.resolve("p/plain") is None


def test_explicit_mustache_does_not_fall_back_to_jinja(root: Path) -> None:
    fs = FilesystemProvider(root, extension=".mustache")
    assert fs.resolve("p/only") is None
    assert fs.engine_of("p/only") is None
    assert fs.resolve("p/both") == "M {{name}}"


def test_explicit_engine_wins_and_unknown_is_refused(root: Path) -> None:
    fs = FilesystemProvider(root)
    assert template_engine_of(fs, "p/only", "mustache") == "mustache"
    assert template_engine_of(InMemoryProvider({"a": "x"}), "a") == "mustache"
    assert template_engine_of(InMemoryProvider({"a": "x"}, engine="jinja"), "a") == "jinja"
    with pytest.raises(ValueError, match="unknown template engine"):
        template_engine_of(fs, "p/only", "handlebars")


def test_ref_to_a_jinja_file_renders_with_jinja(root: Path) -> None:
    fs = FilesystemProvider(root)
    assert render(RenderRequest(payload={"tags": ["a", "b"]}, provider=fs, ref="p/only")) == "a,b"
    out = render(RenderRequest(payload={"name": "x&y"}, provider=fs, ref="p/inc", format="html"))
    assert out == "<x&amp;y>!"


def test_inline_text_is_mustache_unless_named() -> None:
    provider = InMemoryProvider({})
    assert render(RenderRequest(payload={"name": "a"}, provider=provider, template="{{ name }}")) == "a"
    out = render(
        RenderRequest(payload={"name": "a"}, provider=provider, template="{{ name | upper }}", engine="jinja")
    )
    assert out == "A"


def test_runtime_check_refuses_a_drifted_jinja_body(root: Path) -> None:
    fs = FilesystemProvider(root)
    with pytest.raises(RenderError, match=f"render verify failed: {ERR_VAR_NOT_ON_PAYLOAD} \\(tags\\)"):
        render(RenderRequest(payload={"tags": []}, provider=fs, ref="p/only",
                             verify=[PayloadField("labels", is_array=True)]))
    ok = render(RenderRequest(payload={"tags": ["a"]}, provider=fs, ref="p/only",
                              verify=[PayloadField("tags", is_array=True)]))
    assert ok == "a"


def test_max_chars_applies_to_jinja() -> None:
    with pytest.raises(RenderError, match="render exceeded maxChars budget: 6 > 3"):
        render(RenderRequest(payload={"name": "abcdef"}, provider=InMemoryProvider({}),
                             template="{{ name }}", engine="jinja", max_chars=3))


def test_pydantic_payload_renders_as_its_json_dump() -> None:
    from enum import Enum

    from pydantic import BaseModel

    class Tier(Enum):
        GOLD = "gold"

    class Member(BaseModel):
        name: str
        tier: Tier

    out = render(RenderRequest(payload=Member(name="Ada", tier=Tier.GOLD), provider=InMemoryProvider({}),
                               template="{{ name }}:{{ tier }}", engine="jinja"))
    assert out == "Ada:gold"


def test_verify_engine_jinja_and_default_mustache() -> None:
    fields = [PayloadField("user", [PayloadField("name")])]
    found = verify("{{ user.nope }}", fields, engine="jinja")
    assert [(e.code, e.path) for e in found] == [(ERR_VAR_NOT_ON_PAYLOAD, "user.nope")]
    assert verify("{{user.name}}", fields) == []


def test_verify_reports_an_unknown_filter_naming_the_line_and_filter() -> None:
    fields = [PayloadField("name"), PayloadField("tags", is_array=True)]
    found = verify("{{ name }}\n{{ name | nosuchfilter }}", fields, engine="jinja")
    assert [(e.code, e.path) for e in found] == [
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "nosuchfilter" (line 2)')
    ]


def test_verify_reports_an_unknown_test_the_same_way() -> None:
    found = verify("{{ name is nosuchtest }}", [PayloadField("name")], engine="jinja")
    assert [(e.code, e.path) for e in found] == [
        (ERR_TEMPLATE_SYNTAX, 'unknown test "nosuchtest" (line 1)')
    ]


def test_verify_finds_a_filter_in_a_branch_a_loop_a_filter_block_and_an_include() -> None:
    provider = InMemoryProvider({"p/part": "{{ name | incbad }}"}, engine="jinja")
    fields = [PayloadField("name"), PayloadField("tags", is_array=True)]
    found = verify(
        '{% if name %}{{ name | branchbad }}{% endif %}{% for t in tags %}{{ t | loopbad }}{% endfor %}'
        '{% filter blockbad %}{{ name }}{% endfilter %}{% include "p/part" %}',
        fields,
        provider=provider,
        engine="jinja",
    )
    assert [(e.code, e.path) for e in found] == [
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "branchbad" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "loopbad" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "blockbad" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'p/part: unknown filter "incbad" (line 1)'),
    ]


def test_verify_reports_every_unknown_filter_in_a_block_filter_chain() -> None:
    found = verify(
        "{% filter inner | upper %}{{ name }}{% endfilter %}"
        "{% set x | first_bad | second_bad %}a{% endset %}",
        [PayloadField("name")],
        engine="jinja",
    )
    assert sorted((e.code, e.path) for e in found) == [
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "first_bad" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "inner" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "second_bad" (line 1)'),
    ]


def test_verify_checks_a_filter_or_test_named_by_a_string_argument() -> None:
    fields = [
        PayloadField("tags", is_array=True),
        PayloadField("posts", fields=[PayloadField("title")], is_array=True),
    ]
    found = verify(
        '{{ tags | map("uper") | list }}{{ tags | select("od") | list }}'
        '{{ tags | reject("evn") | list }}{{ posts | selectattr("title", "nosuch") | list }}'
        '{{ posts | rejectattr("title", "nope") | list }}'
        '{{ tags | map("upper") | select("string") | list }}',
        fields,
        engine="jinja",
    )
    assert [(e.code, e.path) for e in found] == [
        (ERR_TEMPLATE_SYNTAX, 'unknown filter "uper" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown test "od" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown test "evn" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown test "nosuch" (line 1)'),
        (ERR_TEMPLATE_SYNTAX, 'unknown test "nope" (line 1)'),
    ]


def test_verify_accepts_the_engine_s_own_and_this_port_s_filters_and_tests() -> None:
    # escape / e / forceescape are re-registered by this port's render environment; the
    # check asks that environment, so these and the engine's own stay clean.
    fields = [PayloadField("name"), PayloadField("tags", is_array=True)]
    found = verify(
        '{{ name | upper }} {{ tags | join(", ") }} {{ tags | sum }} {{ name | escape }}'
        ' {{ name | default("x") }} {{ name is defined }}',
        fields,
        engine="jinja",
    )
    assert found == []


_MIX_FIELDS = [PayloadField("name"), PayloadField("tags", is_array=True)]


def test_mustache_partial_that_is_jinja_is_refused(root: Path) -> None:
    provider = FilesystemProvider(root)
    with pytest.raises(RenderError, match=ERR_TEMPLATE_ENGINE_UNSUPPORTED):
        render(RenderRequest(payload={"tags": []}, provider=provider, ref="p/mix-m"))
    errors = verify("{{> p/only}}", _MIX_FIELDS, provider=provider)
    assert [(e.code, e.path) for e in errors] == [(ERR_TEMPLATE_ENGINE_UNSUPPORTED, "p/only")]


def test_jinja_include_that_is_mustache_is_refused(root: Path) -> None:
    provider = FilesystemProvider(root)
    with pytest.raises(RenderError, match=ERR_TEMPLATE_ENGINE_UNSUPPORTED):
        render(RenderRequest(payload={"name": "x"}, provider=provider, ref="p/mix-j"))
    errors = verify('{% include "p/plain" %}', _MIX_FIELDS, provider=provider, engine="jinja")
    assert [(e.code, e.path) for e in errors] == [(ERR_TEMPLATE_ENGINE_UNSUPPORTED, "p/plain")]


def _jinja(template: str, payload: object, fmt: str = "text") -> str:
    return render(
        RenderRequest(payload=payload, provider=InMemoryProvider({}), template=template, format=fmt, engine="jinja")
    )


@dataclass
class _Greeting:
    name: str


def test_dataclass_and_object_payloads_are_read_by_field() -> None:
    assert _jinja("[{{ name }}]", _Greeting("Ada")) == "[Ada]"

    class Plain:
        def __init__(self) -> None:
            self.name = "Bo"

    assert _jinja("[{{ name }}]", Plain()) == "[Bo]"


def test_a_payload_with_no_fields_is_refused() -> None:
    with pytest.raises(RenderError, match="a Jinja payload must be a mapping or an object"):
        _jinja("{{ x }}", 5)


def test_a_missing_key_raises_at_any_depth_and_a_null_renders_empty() -> None:
    with pytest.raises(RenderError, match="ERR_VAR_NOT_ON_PAYLOAD"):
        _jinja("[{{ v.x.y }}]", {"v": {}})
    assert _jinja("[{{ v }}]", {"v": None}) == "[]"


def test_an_engine_failure_is_a_render_error() -> None:
    with pytest.raises(RenderError, match="jinja render failed"):
        _jinja("{% for i in items %}{{ i }}{% endfor %}", {"items": None})


def test_engine_globals_cannot_be_printed_through_filters_or_aliases_but_stay_callable() -> None:
    for name in ("range", "dict", "lipsum", "cycler", "joiner", "namespace"):
        for expr in (
            f"{{{{ {name} }}}}",
            f"{{{{ {name} | safe }}}}",
            f"{{{{ {name} | escape }}}}",
            f"{{{{ {name} | e }}}}",
            f"{{{{ {name} | forceescape }}}}",
            f"{{% set g = {name} %}}{{{{ g }}}}",
            f"{{{{ {name} | string }}}}",
            f"{{{{ {name} | upper }}}}",
            f"{{{{ {name} ~ '' }}}}",
            f"{{{{ [{name}] }}}}",
            f"{{{{ [{name}] | join }}}}",
            f"{{{{ {name}._target }}}}",
        ):
            with pytest.raises(RenderError, match=r"^render verify failed: ERR_VAR_NOT_ON_PAYLOAD$"):
                _jinja(expr, {"name": "Ada"})
    for expr in ("{{ cycler.next }}", "{{ self }}", "{{ self | string }}", "{{ self ~ '' }}"):
        with pytest.raises(RenderError, match=r"^render verify failed: ERR_VAR_NOT_ON_PAYLOAD$"):
            _jinja(expr, {"name": "Ada"})
    assert _jinja("{% block b %}x{% endblock %}{{ self.b() }}", {}) == "xx"
    assert _jinja("{% set ns = namespace(v=1) %}{{ ns.v }}", {}) == "1"
    assert _jinja("{{ dict(a=1).a }}", {}) == "1"
    assert _jinja("{{ lipsum(1) | length > 0 }}", {}) == "true"
