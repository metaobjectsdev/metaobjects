"""Behavioural tests for view groups and view validators on generated Create/Patch models."""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

from metaobjects import FileSource, MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen


def _load_and_generate(tmp_path: Path, model: dict[str, object], entity: str) -> object:
    meta_path = tmp_path / "model.json"
    meta_path.write_text(json.dumps(model), encoding="utf-8")
    loaded = MetaDataLoader().load([FileSource(meta_path)])
    assert not loaded.errors, loaded.errors
    out = tmp_path / "gen"
    out.mkdir()
    run_gen(GenConfig(out_dir=str(out)), loaded.root, generators=[entity_model(), router_generator()])
    (out / "__init__.py").write_text("", encoding="utf-8")
    mod_name = f"_mo_wg_{tmp_path.name}_{entity}".replace("-", "_")
    spec = importlib.util.spec_from_file_location(mod_name, out / f"{entity}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def test_narrows_create_and_patch_and_runs_only_active_view_validators(tmp_path: Path) -> None:
    model = {
        "metadata": {
            "package": "acme::grp",
            "children": [
                {
                    "object.entity": {
                        "name": "Contact",
                        "children": [
                            {"source.rdb": {"name": "contacts", "@table": "contacts"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "name", "@required": True}},
                            {
                                "field.string": {
                                    "name": "email",
                                    "@required": True,
                                    "children": [
                                        {"validator.regex": {"name": "basic", "@pattern": r"^[^@ ]+@[^@ ]+\.[^@ ]+$"}},
                                        {
                                            "view.text": {
                                                "name": "entry",
                                                "children": [{"validator.length": {"name": "minLen", "@min": 6}}],
                                            }
                                        },
                                        {
                                            "view.text": {
                                                "name": "corpOnly",
                                                "children": [{"validator.regex": {"name": "corp", "@pattern": r"^[^@ ]+@corp\.example$"}}],
                                            }
                                        },
                                    ],
                                }
                            },
                            {
                                "field.string": {
                                    "name": "note",
                                    "children": [
                                        {"view.textarea": {"name": "plain"}},
                                        {
                                            "view.textarea": {
                                                "name": "tagged",
                                                "children": [{"validator.length": {"name": "minTag", "@min": 5}}],
                                            }
                                        },
                                    ],
                                }
                            },
                            {"field.string": {"name": "internalCode", "@default": "AUTO"}},
                            {"group.views": {"name": "create", "@views": ["name", "email.entry", "email.corpOnly"]}},
                            {"group.views": {"name": "update", "@views": ["email.corpOnly", "note"]}},
                            {"group.views": {"name": "review", "@views": ["name", "note.tagged"]}},
                        ],
                    }
                }
            ],
        }
    }
    mod = _load_and_generate(tmp_path, model, "Contact")
    create_cls = getattr(mod, "ContactCreate")
    patch_cls = getattr(mod, "ContactPatch")

    # Create accepts valid input and drops fields outside create; first entry (email.entry) wins
    created = create_cls(name="Ada", email="ada@example.org", internalCode="OVERRIDE", note="hi")
    assert created.model_fields_set == {"name", "email"}

    # email.entry min length 6 refuses length-5 email
    with pytest.raises(ValidationError):
        create_cls(name="Ada", email="a@b.c")

    # Update drops fields outside update (name, internalCode) and enforces BOTH field + view regex on email.corpOnly
    patched = patch_cls(name=None, internalCode="OVERRIDE", note="hi")
    assert patched.model_fields_set == {"note"}
    with pytest.raises(ValidationError):
        patch_cls(email="ada@other.org")
    assert patch_cls(email="ada@corp.example").email == "ada@corp.example"


def test_refuses_required_field_omitted_from_create_group(tmp_path: Path) -> None:
    model = {
        "metadata": {
            "package": "acme::grp",
            "children": [
                {
                    "object.entity": {
                        "name": "Broken",
                        "children": [
                            {"source.rdb": {"name": "broken", "@table": "broken"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "title", "@required": True}},
                            {"field.string": {"name": "owner", "@required": True}},
                            {"group.views": {"name": "create", "@views": ["title"]}},
                        ],
                    }
                }
            ],
        }
    }
    meta_path = tmp_path / "broken.json"
    meta_path.write_text(json.dumps(model), encoding="utf-8")
    loaded = MetaDataLoader().load([FileSource(meta_path)])
    assert not loaded.errors
    with pytest.raises(ValueError) as exc_info:
        run_gen(GenConfig(out_dir=str(tmp_path / "out")), loaded.root, generators=[entity_model()])
    msg = str(exc_info.value)
    assert "Broken" in msg
    assert "owner" in msg
    assert "create" in msg


def test_allows_required_fields_with_defaults_autoset_readonly_or_secret(tmp_path: Path) -> None:
    model = {
        "metadata": {
            "package": "acme::grp",
            "children": [
                {
                    "object.entity": {
                        "name": "Covered",
                        "children": [
                            {"source.rdb": {"name": "covered", "@table": "covered"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "title", "@required": True}},
                            {"field.string": {"name": "status", "@required": True, "@default": "draft"}},
                            {"field.timestamp": {"name": "createdAt", "@required": True, "@autoSet": "onCreate"}},
                            {"field.string": {"name": "secretToken", "@required": True, "@secret": True}},
                            {"field.string": {"name": "systemFlag", "@required": True, "@mutability": "readOnly"}},
                            {"group.views": {"name": "create", "@views": ["title"]}},
                        ],
                    }
                }
            ],
        }
    }
    mod = _load_and_generate(tmp_path, model, "Covered")
    create_cls = getattr(mod, "CoveredCreate")
    assert create_cls(title="Hello").title == "Hello"
