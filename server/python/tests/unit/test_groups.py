"""Unit tests for the screens vocabulary (ADR-0075): group_members() and the four load checks."""
from __future__ import annotations

import json

from metaobjects import ErrorCode, InMemoryStringSource, MetaDataLoader, group_members


def _load(doc: dict):
    return MetaDataLoader(strict=True).load([InMemoryStringSource(json.dumps(doc), id="model.json")])


def test_group_members_declared_inherited_extended_and_defaults() -> None:
    res = _load(
        {
            "metadata.root": {
                "package": "demo",
                "children": [
                    {
                        "object.entity": {
                            "name": "Tracked",
                            "abstract": True,
                            "children": [
                                {"field.uuid": {"name": "id", "@mutability": "readOnly"}},
                                {"field.timestamp": {"name": "createdAt", "@autoSet": "onCreate"}},
                                {"field.timestamp": {"name": "updatedAt", "@autoSet": "onUpdate"}},
                                {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "uuid"}},
                                {
                                    "group.members": {
                                        "name": "stamps",
                                        "children": [
                                            {"member.field": {"name": "id"}},
                                            {"member.field": {"name": "createdAt"}},
                                            {"member.field": {"name": "updatedAt"}},
                                        ],
                                    }
                                },
                                {"group.members": {"name": "list", "children": [{"member.field": {"name": "id"}}]}},
                            ],
                        }
                    },
                    {
                        "object.entity": {
                            "name": "Client",
                            "extends": "Tracked",
                            "children": [
                                {"source.rdb": {"@table": "client"}},
                                {"field.string": {"name": "name", "@required": True}},
                                {"field.string": {"name": "site"}},
                                {"field.string": {"name": "note", "@formExclude": True}},
                                {
                                    "group.members": {
                                        "name": "create",
                                        "children": [
                                            {"member.field": {"name": "name"}},
                                            {"member.field": {"name": "site"}},
                                        ],
                                    }
                                },
                                {"group.members": {"name": "update", "extends": "Client.create"}},
                                {
                                    "group.members": {
                                        "name": "view",
                                        "extends": "Client.create",
                                        "children": [{"member.field": {"name": "updatedAt"}}],
                                    }
                                },
                                {
                                    "group.members": {
                                        "name": "list",
                                        "extends": "Tracked.list",
                                        "children": [
                                            {"member.field": {"name": "name"}},
                                            {"member.field": {"name": "site"}},
                                        ],
                                    }
                                },
                            ],
                        }
                    },
                    {
                        "object.entity": {
                            "name": "Plain",
                            "children": [
                                {"field.uuid": {"name": "id"}},
                                {"field.string": {"name": "title"}},
                                {"field.string": {"name": "internal", "@formExclude": True}},
                                {"field.string": {"name": "secret", "@secret": True}},
                                {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "uuid"}},
                                {"layout.dataGrid": {"name": "list", "@columns": ["title"]}},
                            ],
                        }
                    },
                ],
            }
        }
    )
    assert res.errors == []
    client = next(c for c in res.root.children() if c.name == "Client")
    assert group_members(client, "create") == ["name", "site"]
    assert group_members(client, "update") == ["name", "site"]
    assert group_members(client, "view") == ["name", "site", "updatedAt"]
    assert group_members(client, "list") == ["id", "name", "site"]
    assert group_members(client, "stamps") == ["id", "createdAt", "updatedAt"]
    assert group_members(client, "choice") == []

    plain = next(c for c in res.root.children() if c.name == "Plain")
    assert group_members(plain, "create") == ["title"]
    assert group_members(plain, "update") == ["title"]
    assert group_members(plain, "view") == ["id", "title", "internal", "secret"]
    assert group_members(plain, "list") == ["title"]


def test_load_checks_refuse_invalid_groups() -> None:
    unresolved = _load(
        {
            "metadata.root": {
                "package": "demo",
                "children": [
                    {
                        "object.entity": {
                            "name": "Client",
                            "children": [
                                {"field.string": {"name": "name"}},
                                {"group.members": {"name": "create", "children": [{"member.field": {"name": "nmae"}}]}},
                            ],
                        }
                    }
                ],
            }
        }
    )
    assert [e.code for e in unresolved.errors] == [ErrorCode.ERR_GROUP_MEMBER_UNRESOLVED]

    not_group = _load(
        {
            "metadata.root": {
                "package": "demo",
                "children": [
                    {"object.entity": {"name": "Tracked", "abstract": True, "children": [{"field.uuid": {"name": "id"}}]}},
                    {
                        "object.entity": {
                            "name": "Client",
                            "extends": "Tracked",
                            "children": [
                                {"field.string": {"name": "name"}},
                                {
                                    "group.members": {
                                        "name": "create",
                                        "extends": "Tracked",
                                        "children": [{"member.field": {"name": "name"}}],
                                    }
                                },
                            ],
                        }
                    },
                ],
            }
        }
    )
    assert [e.code for e in not_group.errors] == [ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP]

    cycle = _load(
        {
            "metadata.root": {
                "package": "demo",
                "children": [
                    {
                        "object.entity": {
                            "name": "Client",
                            "children": [
                                {"field.string": {"name": "name"}},
                                {
                                    "group.members": {
                                        "name": "a",
                                        "extends": "Client.b",
                                        "children": [{"member.field": {"name": "name"}}],
                                    }
                                },
                                {"group.members": {"name": "b", "extends": "Client.a"}},
                            ],
                        }
                    }
                ],
            }
        }
    )
    assert [e.code for e in cycle.errors] == [ErrorCode.ERR_GROUP_EXTENDS_CYCLE]

    form_excluded = _load(
        {
            "metadata.root": {
                "package": "demo",
                "children": [
                    {
                        "object.entity": {
                            "name": "Client",
                            "children": [
                                {"field.string": {"name": "name"}},
                                {"field.string": {"name": "note", "@formExclude": True}},
                                {
                                    "group.members": {
                                        "name": "create",
                                        "children": [
                                            {"member.field": {"name": "name"}},
                                            {"member.field": {"name": "note"}},
                                        ],
                                    }
                                },
                            ],
                        }
                    }
                ],
            }
        }
    )
    assert [e.code for e in form_excluded.errors] == [ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED]
