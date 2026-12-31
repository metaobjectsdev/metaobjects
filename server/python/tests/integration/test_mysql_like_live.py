"""``like`` through the ObjectManagerDb MySQL driver against a real MySQL server."""
from __future__ import annotations

from contextlib import closing

from metaobjects import load_string
from metaobjects.runtime.drivers import MySqlDriver
from metaobjects.runtime.object_manager_db import ObjectManagerDb

from .mysql_container import MySqlInfo
from .mysql_container import connect as mysql_connect
from tests.proof import prove_case

_MODEL = """
{ "metadata.root": { "package": "likelive", "children": [
  { "object.entity": { "name": "Tag", "children": [
    { "source.rdb": { "@table": "tags" } },
    { "field.long": { "name": "id" } },
    { "field.string": { "name": "label" } },
    { "identity.primary": { "name": "pk", "@fields": "id" } }
  ] } }
] } }
"""


def test_like_underscore_matches_one_multi_byte_character(mysql_empty: MySqlInfo) -> None:
    with closing(mysql_connect(mysql_empty)) as conn:
        cur = conn.cursor()
        cur.execute("CREATE TABLE tags (id BIGINT PRIMARY KEY, label VARCHAR(20))")
        cur.execute("INSERT INTO tags (id, label) VALUES (1, 'né'), (2, 'Né')")
        conn.commit()
        cur.close()
        om = ObjectManagerDb(load_string(_MODEL).root, MySqlDriver(conn))
        assert [r["label"] for r in om.find_many("Tag", {"label": {"like": "n_"}})] == ["né"]
    prove_case("own/mysql-runtime")
