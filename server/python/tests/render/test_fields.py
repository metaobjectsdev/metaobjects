"""A template name must be a field of the data, whatever shape the data arrives in."""

from __future__ import annotations

import datetime
import enum
from collections import namedtuple
from dataclasses import dataclass
from typing import Any

import pytest
from pydantic import BaseModel, ConfigDict

from metaobjects.render import InMemoryProvider
from metaobjects.render.renderer import RenderRequest, render


class Named:
    def __init__(self, name: str) -> None:
        self.name = name

    @property
    def label(self) -> str:
        return f"label:{self.name}"


class Person(Named):
    def summary(self) -> str:
        return f"person {self.name}"


class Dynamic:
    def __getattr__(self, name: str) -> str:
        if name.startswith("x_"):
            return name
        raise AttributeError(name)


@dataclass(frozen=True, slots=True)
class Slotted:
    name: str


class Model(BaseModel):
    name: str


class Open(BaseModel):
    model_config = ConfigDict(extra="allow")
    name: str


class SlottedKeyed:
    __slots__ = ("_data",)

    def __init__(self) -> None:
        self._data = {"nick": "ace"}

    @property
    def title(self) -> str:
        return "Dr"

    def __getattr__(self, name: str) -> str:
        return self._data[name]


class Keyed(SlottedKeyed):
    """The same class with a ``__dict__``."""


class Colour(enum.Enum):
    RED = "r"


Point = namedtuple("Point", "x y")


def _jinja(template: str, **payload: Any) -> str:
    return render(RenderRequest(template=template, payload=payload, provider=InMemoryProvider({}), engine="jinja"))


def test_an_object_offers_what_its_classes_declare() -> None:
    assert _jinja("{{ p.name }} {{ p.label }} {{ p.summary() }}", p=Person("Ada")) == (
        "Ada label:Ada person Ada"
    )
    assert _jinja("{{ p.name }}{{ q.name }}{{ r.y }}", p=Slotted("a"), q=Model(name="b"), r=Point(1, 2)) == "ab2"
    assert _jinja("{{ d.x_1 }}{% if d.other %}yes{% endif %}", d=Dynamic()) == "x_1"


@pytest.mark.parametrize(
    ("value", "name"),
    [
        (Person("Ada"), "__class__"),
        (Person("Ada"), "__init__"),
        (Person("Ada"), "__dict__"),
        (Dynamic(), "__class__"),
        (Model(name="a"), "model_dump"),
        (Model(name="a"), "model_config"),
        (Open(name="a"), "model_config"),
        (Point(1, 2), "_asdict"),
        (Point(1, 2), "count"),
        (Colour.RED, "__members__"),
        (datetime.date(2026, 1, 2), "year"),
        ("text", "upper"),
        ("text", "length"),
        ([1], "append"),
        ({"a": 1}, "items"),
    ],
)
def test_a_name_the_value_does_not_declare_is_absent(value: Any, name: str) -> None:
    for template in (f"{{{{ v.{name} }}}}", f"{{{{ v['{name}'] }}}}", f"{{{{ v | attr('{name}') }}}}"):
        with pytest.raises(Exception, match="ERR_VAR_NOT_ON_PAYLOAD"):
            _jinja(template, v=value)
    assert _jinja(f"{{% if v.{name} %}}yes{{% else %}}no{{% endif %}}", v=value) == "no"


@pytest.mark.parametrize("cls", [Keyed, SlottedKeyed])
def test_a_class_that_answers_names_itself_offers_them(cls: type) -> None:
    assert _jinja("{{ v.title }} {{ v.nick }}", v=cls()) == "Dr ace"


def test_the_extra_fields_of_a_model_are_data() -> None:
    item = Open(name="a", extra_field="b", copy="c")
    assert _jinja("{{ v.item.extra_field }}{{ v.item['extra_field'] }}{{ v.item.copy }}", v={"item": item}) == "bbc"


def test_a_string_has_no_indexes_and_a_list_has_a_length() -> None:
    with pytest.raises(Exception, match="ERR_VAR_NOT_ON_PAYLOAD"):
        _jinja("{{ s[0] }}", s="abc")
    assert _jinja("{{ l.length }} {{ l['length'] }} {{ l[1] }} {{ s | length }}", l=[1, 2], s="abc") == "2 2 2 3"


def test_an_absent_name_has_no_names_either() -> None:
    with pytest.raises(Exception, match="ERR_VAR_NOT_ON_PAYLOAD"):
        _jinja("{{ missing.__class__ }}")


def test_a_key_wins_and_the_engines_own_objects_keep_their_names() -> None:
    assert _jinja("{{ v['items'] }} {{ v.items }}", v={"items": "own"}) == "own own"
    assert _jinja("{% for i in l %}{{ loop.index }}{{ loop.cycle('a', 'b') }}{% endfor %}", l=[1, 2]) == "1a2b"
    assert _jinja("{% set n = namespace(a=1) %}{% set n.a = 2 %}{{ n.a }}") == "2"
