"""Render a Jinja body (ADR-0061) with jinja2, through the same provider and the same
format-driven escapers as the Mustache path.

Output matches the TypeScript port (nunjucks) for the shared Jinja vocabulary — gated by
``fixtures/jinja-render-conformance/``. These settings make that hold:

* every ``{{ … }}`` value is printed the way the Mustache renderer prints it (``True`` →
  ``true``, ``1.0`` → ``1``, ``None`` → empty) and then escaped for the request's format;
  ``| safe`` marks a value as already-escaped and bypasses the escaper, and ``| escape`` /
  ``| e`` / ``| forceescape`` escape with that same escaper, as in nunjucks;
* what a macro, a ``call`` block or a block ``set`` renders is already escaped, so printing
  it does not escape it again (nunjucks returns those as safe strings);
* a lookup on a missing key chains however deep (``v.x.y``) and stays undefined, and
  PRINTING an undefined value raises ``render verify failed: ERR_VAR_NOT_ON_PAYLOAD`` (a
  present null prints empty); every engine failure surfaces as ``JinjaRenderError``;
* ``v.x`` and ``v["x"]`` read a field of the data (:mod:`.fields`): a name the value only gets
  from the language is as absent as any other missing key;
* a trailing newline is kept (jinja2 drops it by default; nunjucks and Mustache keep it);
* the static template graph is checked first, so a cycle or a missing template fails with
  the Mustache path's messages (``partial cycle:``, ``unresolved partial:``).
"""

from __future__ import annotations

import dataclasses
from collections.abc import Mapping
from functools import lru_cache
from typing import Any

from . import escapers
from .fields import ABSENT, read_field
from .engine import TEMPLATE_ENGINE_JINJA, partial_engine_message, partial_engine_mismatch
from .jinja_verify import jinja2_module, parse_jinja, ref_of_template_name
from .payload_accessors import pydantic_model_to_template_mapping
from .renderer import TEMPLATE_CACHE_SIZE, _stringify
from .verify import ERR_VAR_NOT_ON_PAYLOAD, MAX_DEPTH, Provider


class JinjaRenderError(Exception):
    """A Jinja render failed before or during template evaluation."""


class _Rendered(str):
    """Text a template already rendered (a macro, a ``call`` body, a block ``set``): its
    values were escaped as they were printed, so printing it again must not escape twice."""


def _concat(parts: Any) -> _Rendered:
    return _Rendered("".join(parts))


def _context(payload: Any) -> dict[str, Any]:
    """The template's top-level names. A Pydantic model (a generated payload model,
    ADR-0056) is its JSON-mode dump keyed by logical MODEL field names (ADR-0079:
    templates keep model names even when fields carry ``@jsonName``), as on the Mustache
    path: enums as their wire values, nested models as mappings. A mapping, a dataclass
    or a plain object is read by its fields; anything else has no names a template could
    address, and is refused."""
    dump = getattr(payload, "model_dump", None)
    if callable(dump) and not isinstance(payload, type):
        return pydantic_model_to_template_mapping(payload)
    if isinstance(payload, Mapping):
        return dict(payload)
    if dataclasses.is_dataclass(payload) and not isinstance(payload, type):
        return {f.name: getattr(payload, f.name) for f in dataclasses.fields(payload)}
    if hasattr(payload, "__dict__") and not isinstance(payload, type):
        return {k: v for k, v in vars(payload).items() if not k.startswith("_")}
    raise JinjaRenderError(f"a Jinja payload must be a mapping or an object, not {type(payload).__name__}")


@lru_cache(maxsize=TEMPLATE_CACHE_SIZE)
def _template_refs(text: str) -> tuple[tuple[str, bool], ...]:
    jinja2 = jinja2_module()
    nodes = jinja2.nodes
    out: list[tuple[str, bool]] = []
    for n in parse_jinja(text).find_all((nodes.Include, nodes.Import, nodes.FromImport, nodes.Extends)):
        t = n.template
        if isinstance(t, nodes.Const) and isinstance(t.value, str):
            out.append((ref_of_template_name(t.value), bool(getattr(n, "ignore_missing", False))))
    return tuple(out)


def _check_template_graph(text: str, provider: Provider, path: list[str]) -> None:
    for ref, optional in _template_refs(text):
        if ref in path:
            raise JinjaRenderError(f"partial cycle: {' -> '.join([*path, ref])}")
        if len(path) >= MAX_DEPTH:
            raise JinjaRenderError(f"partial depth exceeded {MAX_DEPTH}: {ref}")
        body = provider.resolve(ref)
        if body is None:
            if optional:
                continue
            raise JinjaRenderError(f"unresolved partial: {ref}")
        if partial_engine_mismatch(provider, ref, TEMPLATE_ENGINE_JINJA):
            raise JinjaRenderError(partial_engine_message(ref, TEMPLATE_ENGINE_JINJA))
        _check_template_graph(body, provider, [*path, ref])


@lru_cache(maxsize=16)
def _environment(format_: str) -> Any:
    """The engine set up for *format_*. Built once per format: nothing in it depends on the
    template, the payload or the provider (the provider's loader goes on an overlay)."""
    jinja2 = jinja2_module()
    from markupsafe import Markup

    def refuse_text(self: Any) -> str:
        raise JinjaRenderError(f"render verify failed: {ERR_VAR_NOT_ON_PAYLOAD}")

    class EngineGlobal:
        """An engine global: callable as ever, refused as soon as anything makes text of it."""

        __slots__ = ("_target",)
        __str__ = __repr__ = refuse_text

        def __init__(self, target: Any) -> None:
            self._target = target

        def __call__(self, /, *args: Any, **kwargs: Any) -> Any:
            return self._target(*args, **kwargs)

    class SelfReference(jinja2.runtime.TemplateReference):  # type: ignore[name-defined, misc]
        """``self``, the one engine name that is not in ``env.globals``."""

        __repr__ = refuse_text

    class FieldTemplate(jinja2.Template):  # type: ignore[name-defined, misc]
        @classmethod
        def _from_namespace(cls, environment: Any, namespace: Any, globals: Any) -> Any:
            namespace["TemplateReference"] = SelfReference
            return super()._from_namespace(environment, namespace, globals)

    def forceescape(value: Any) -> Markup:
        if value is None or isinstance(value, jinja2.Undefined):
            return Markup("")
        return Markup(escapers.escape(format_, _stringify(value)))

    def escape(value: Any) -> Any:
        return value if isinstance(value, (Markup, _Rendered)) else forceescape(value)

    def finalize(value: Any) -> str:
        # A value absent from the payload is a missing variable and raises, as on the
        # Mustache path; a present null still prints empty. The engine does not hand
        # the variable's name over at this point, so the message carries none.
        if isinstance(value, jinja2.Undefined):
            raise JinjaRenderError(f"render verify failed: {ERR_VAR_NOT_ON_PAYLOAD}")
        return str(escape(value))

    def is_engine_object(value: Any) -> bool:
        if isinstance(value, SelfReference):
            return True
        return type(value).__module__.partition(".")[0] == "jinja2"

    class FieldEnvironment(jinja2.Environment):  # type: ignore[name-defined, misc]
        """Reads every member through :func:`read_field`. The engine's own objects (``loop``,
        ``cycler``, ``namespace``, an imported template) keep their public names."""

        def getattr(self, obj: Any, attribute: str) -> Any:
            return self._read(obj, attribute, item_first=False)

        def getitem(self, obj: Any, argument: Any) -> Any:
            return self._read(obj, argument, item_first=True)

        def _read(self, obj: Any, key: Any, *, item_first: bool) -> Any:
            if isinstance(obj, jinja2.Undefined):
                return obj
            if is_engine_object(obj):
                if isinstance(key, str) and key.startswith("_"):
                    return self.undefined(obj=obj, name=key)
                return super().getitem(obj, key) if item_first else super().getattr(obj, key)
            found = read_field(obj, key, item_first=item_first)
            return self.undefined(obj=obj, name=key) if found is ABSENT else found

    env = FieldEnvironment(
        autoescape=False,
        keep_trailing_newline=True,
        finalize=finalize,
        undefined=jinja2.ChainableUndefined,
    )
    env.globals = {name: EngineGlobal(value) for name, value in env.globals.items()}
    env.template_class = FieldTemplate
    env.concat = _concat
    env.filters.update(escape=escape, e=escape, forceescape=forceescape)
    return env


@lru_cache(maxsize=1)
def render_environment_names() -> tuple[frozenset[str], frozenset[str]]:
    """The filter and test names the Jinja render environment knows — the engine's own
    plus the ones this port adds in :func:`_environment`. The verify check (:mod:`.jinja_verify`)
    asks THIS environment, so the check and the render can never disagree about what
    exists, and no list of names is written by hand. The names do not depend on the
    format — the format picks the escaper closures only — so any registered format
    answers for all."""
    env = _environment(escapers.FORMATS[0])
    return frozenset(env.filters), frozenset(env.tests)


@lru_cache(maxsize=TEMPLATE_CACHE_SIZE)
def _compiled(format_: str, text: str, name: str | None) -> Any:
    """The code of one template text. The format is part of the key because the compiler
    prints a template's constants through the format's escaper."""
    return _environment(format_).compile(text, name)


class _ProviderLoader:
    """What jinja2 asks of an environment's loader, answered by one render's *provider*."""

    def __init__(self, provider: Provider, format_: str) -> None:
        self._provider = provider
        self._format = format_

    def load(self, environment: Any, name: str, globals: Any = None) -> Any:
        src = self._provider.resolve(ref_of_template_name(name))
        if src is None:
            raise jinja2_module().TemplateNotFound(name)
        code = _compiled(self._format, src, name)
        return environment.template_class.from_code(environment, code, globals or {}, lambda: False)


def render_jinja(body: str, ref: str | None, payload: Any, provider: Provider, format_: str) -> str:
    """Render Jinja ``body`` (whose own ref, when it has one, is ``ref``) against ``payload``."""
    jinja2 = jinja2_module()

    try:
        _check_template_graph(body, provider, [ref] if ref is not None else [])
    except jinja2.TemplateSyntaxError as e:
        raise JinjaRenderError(f"template syntax error: {e.message}") from e

    env = _environment(format_).overlay(loader=_ProviderLoader(provider, format_))
    context = _context(payload)
    try:
        code = _compiled(format_, body, None)
        return str(env.template_class.from_code(env, code, env.make_globals(None)).render(**context))
    except jinja2.TemplateSyntaxError as e:
        raise JinjaRenderError(f"template syntax error: {e.message}") from e
    except (jinja2.TemplateError, TypeError, ValueError, AttributeError, KeyError) as e:
        raise JinjaRenderError(f"jinja render failed: {type(e).__name__}: {e}") from e


__all__ = ["JinjaRenderError", "render_environment_names", "render_jinja"]
