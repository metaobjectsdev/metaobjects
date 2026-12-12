"""What a render works out from a template's text is kept between renders (both engines). The
kept form must render what a fresh one renders, whatever provider, format or payload the next
render brings, from any thread, and the caches must stay bounded. What each template renders to
is pinned by the render conformance corpora."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest

from metaobjects.render import InMemoryProvider
from metaobjects.render import jinja_render, renderer
from metaobjects.render.renderer import TEMPLATE_CACHE_SIZE, RenderError, RenderRequest, render

ENGINES = ("mustache", "jinja")
INCLUDE = {"mustache": "{{> part}}", "jinja": '{% include "part" %}'}
CACHES = {
    "mustache": (renderer._partial_tags, renderer._tokenize),
    "jinja": (jinja_render._template_refs, jinja_render._compiled),
}


def _render(engine: str, text: str, payload: dict[str, Any], partials: dict[str, str] | None = None,
            format_: str = "text") -> str:
    provider = InMemoryProvider(partials or {}, engine=engine)
    return render(RenderRequest(payload=payload, provider=provider, template=text, engine=engine, format=format_))


@pytest.mark.parametrize("engine", ENGINES)
def test_a_repeated_text_is_worked_out_once(engine: str) -> None:
    text = f"once {engine} {{{{ v }}}}"
    _render(engine, text, {"v": "a"})
    misses = [c.cache_info().misses for c in CACHES[engine]]
    assert _render(engine, text, {"v": "b"}) == f"once {engine} b"
    assert [c.cache_info().misses for c in CACHES[engine]] == misses


@pytest.mark.parametrize("engine", ENGINES)
def test_the_caches_are_bounded(engine: str) -> None:
    for i in range(TEMPLATE_CACHE_SIZE + 20):
        assert _render(engine, f"bound {i} {{{{ v }}}}", {"v": "a"}) == f"bound {i} a"
    for cache in CACHES[engine]:
        assert cache.cache_info().maxsize == TEMPLATE_CACHE_SIZE
        assert cache.cache_info().currsize == TEMPLATE_CACHE_SIZE


@pytest.mark.parametrize("engine", ENGINES)
def test_each_render_uses_its_own_provider(engine: str) -> None:
    text = INCLUDE[engine]
    assert _render(engine, text, {}, {"part": "one"}) == "one"
    assert _render(engine, text, {}, {"part": "two"}) == "two"
    with pytest.raises(RenderError, match="unresolved partial: part"):
        _render(engine, text, {})
    assert _render(engine, text, {}, {"part": "one"}) == "one"


@pytest.mark.parametrize("engine", ENGINES)
def test_each_render_escapes_for_its_own_format(engine: str) -> None:
    text = "{{ v }}" + INCLUDE[engine]
    for _ in range(2):
        assert _render(engine, text, {"v": "&"}, {"part": "{{ v }}"}, "text") == "&&"
        assert _render(engine, text, {"v": "&"}, {"part": "{{ v }}"}, "html") == "&amp;&amp;"


def test_a_jinja_constant_is_escaped_for_its_own_format() -> None:
    # The compiler prints a constant through the format's escaper, so the code differs by format.
    for _ in range(2):
        assert _render("jinja", '{{ "<" }}', {}, format_="text") == "<"
        assert _render("jinja", '{{ "<" }}', {}, format_="html") == "&lt;"


def test_jinja_blocks_and_run_time_names_render_the_same_again() -> None:
    partials = {"base": "[{% block body %}{% endblock %}]", "a": "A{{ v }}", "b": "B{{ v }}"}
    text = '{% extends "base" %}{% block body %}{% include name %}{% endblock %}'
    for name, v in (("a", "1"), ("b", "2"), ("a", "3")):
        assert _render("jinja", text, {"name": name, "v": v}, partials) == f"[{name.upper()}{v}]"


@pytest.mark.parametrize(
    ("engine", "text"),
    [
        ("mustache", "{{missing}}"),
        ("mustache", "{{#open}}"),
        ("mustache", "{{=<% %>=}}"),
        ("jinja", "{{ missing }}"),
        ("jinja", "{% if %}"),
        ("jinja", "{% include name %}"),
    ],
)
def test_a_failure_is_the_same_each_time(engine: str, text: str) -> None:
    messages = []
    for _ in range(2):
        with pytest.raises(RenderError) as e:
            _render(engine, text, {"name": "bad"}, {"bad": "{% if %}"})
        messages.append(str(e.value))
    assert messages[0] == messages[1]


@pytest.mark.parametrize("engine", ENGINES)
def test_concurrent_renders_do_not_mix(engine: str) -> None:
    text = f"threads {engine} {{{{ v }}}}" + INCLUDE[engine]

    def one(i: int) -> tuple[str, str]:
        html = i % 2 == 1
        out = _render(engine, text, {"v": f"{i}<"}, {"part": f"|{i % 5}|{{{{ v }}}}"}, "html" if html else "text")
        v = f"{i}&lt;" if html else f"{i}<"
        return out, f"threads {engine} {v}|{i % 5}|{v}"

    for cache in CACHES[engine]:
        cache.cache_clear()
    with ThreadPoolExecutor(max_workers=16) as pool:
        for out, expected in pool.map(one, range(600)):
            assert out == expected
