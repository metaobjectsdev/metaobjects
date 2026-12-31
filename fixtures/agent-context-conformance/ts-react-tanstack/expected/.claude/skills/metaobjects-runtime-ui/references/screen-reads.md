# Loading a screen: one example of each read

## Contents
- The model behind the five reads
- What each read returns
- A costly result: work it out, store it, show it

The rule is in `SKILL.md`, "One screen, one read". How to write each declaration is in the
`metaobjects-authoring` skill: `references/sources.md` (read-views),
`references/read-views-and-projections.md` and `references/declaring-reports.md`.

## The model behind the five reads

`Author` and `Post` each write to a table and read through a view. `meta migrate` writes the views.

```json
{ "metadata.root": { "package": "blog", "children": [
  { "object.entity": { "name": "Author", "children": [
    { "source.rdb": { "@kind": "table", "@table": "authors" } },
    { "source.rdb": { "@kind": "view", "@view": "v_author", "@role": "replica" } },
    { "field.long": { "name": "id" } },
    { "field.string": { "name": "name", "@required": true, "@maxLength": 100, "@filterable": true, "@sortable": true } },
    { "field.int": { "name": "postCount", "@sortable": true, "children": [
      { "origin.aggregate": { "@agg": "count", "@of": "Post.id", "@via": "Author.posts" } } ]}},
    { "field.long": { "name": "totalViews", "@sortable": true, "children": [
      { "origin.aggregate": { "@agg": "sum", "@of": "Post.views", "@via": "Author.posts" } } ]}},
    { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
    { "relationship.composition": { "name": "posts", "@objectRef": "Post", "@cardinality": "many" } }
  ]}},
  { "object.entity": { "name": "Post", "children": [
    { "source.rdb": { "@kind": "table", "@table": "posts" } },
    { "source.rdb": { "@kind": "view", "@view": "v_post", "@role": "replica" } },
    { "field.long": { "name": "id" } },
    { "field.string": { "name": "title", "@required": true, "@maxLength": 200, "@filterable": true, "@sortable": true } },
    { "field.long": { "name": "authorId", "@required": true, "@filterable": true } },
    { "field.long": { "name": "views", "@required": true } },
    { "field.date": { "name": "postedOn", "@required": true } },
    { "field.string": { "name": "authorName", "@filterable": true, "@sortable": true, "children": [
      { "origin.passthrough": { "@from": "Author.name", "@via": "Post.author" } } ]}},
    { "field.string": { "name": "readingLevel", "children": [
      { "origin.passthrough": { "@from": "PostReadingLevel.level", "@via": "Post.reading" } } ]}},
    { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
    { "dimension.time": { "name": "postedOn", "@of": "Post.postedOn", "@grains": ["month"] } },
    { "measure.aggregate": { "name": "totalViews", "@agg": "sum", "@of": "Post.views" } },
    { "identity.reference": { "name": "refAuthor", "@fields": "authorId", "@references": "Author" } },
    { "relationship.association": { "name": "author", "@objectRef": "Author", "@cardinality": "one" } },
    { "relationship.composition": { "name": "reading", "@objectRef": "PostReadingLevel", "@cardinality": "one" } }
  ]}},
  { "object.entity": { "name": "PostReadingLevel", "children": [
    { "source.rdb": { "@table": "post_reading_levels" } },
    { "field.long": { "name": "postId", "@required": true } },
    { "field.string": { "name": "inputKey", "@required": true, "@maxLength": 100 } },
    { "field.string": { "name": "level", "@required": true, "@maxLength": 20 } },
    { "field.timestamp": { "name": "workedOutAt", "@required": true } },
    { "identity.primary": { "name": "id", "@fields": "postId", "@generation": "assigned" } },
    { "identity.reference": { "name": "refPost", "@fields": "postId", "@references": "Post" } }
  ]}},
  { "object.report": { "name": "ViewsByMonth", "@from": "Post", "@dimensions": ["postedOn:month"], "@measures": ["totalViews"], "children": [
    { "source.rdb": { "@kind": "view", "@view": "v_views_by_month" } }
  ]}}
]}}
```

## What each read returns

Each request below runs one SQL statement, however many rows there are.

A list of authors, by name. The same rows carry a count and a total:

```
GET /authors?sort=name:asc&limit=50
[{"id":1,"name":"Ada","postCount":2,"totalViews":40},
 {"id":2,"name":"Ben","postCount":1,"totalViews":5},
 {"id":3,"name":"Cleo","postCount":0,"totalViews":null}]
```

The same list, sorted by the count:

```
GET /authors?sort=postCount:desc
[{"id":1,"name":"Ada","postCount":2,"totalViews":40},
 {"id":2,"name":"Ben","postCount":1,"totalViews":5},
 {"id":3,"name":"Cleo","postCount":0,"totalViews":null}]
```

A list with a column of another entity (`authorName`) and a stored result (`readingLevel`):

```
GET /posts?limit=2
[{"id":1,"title":"Boats","authorId":1,"views":10,"postedOn":"2026-01-05","authorName":"Ada","readingLevel":"hard"},
 {"id":2,"title":"Apples","authorId":1,"views":30,"postedOn":"2026-02-05","authorName":"Ada","readingLevel":"hard"}]
```

Totals per month, from the report:

```
GET /views_by_months
[{"postedOnMonth":"2026-01-01","totalViews":10},
 {"postedOnMonth":"2026-02-01","totalViews":35}]
```

A count of no rows is `0`; a sum of no rows is `null`.

Every language serves these lists. In Java and Python the generated route calls a repository that
you write: make its list method one query on the view.

## A costly result: work it out, store it, show it

MetaObjects generates the table, the types and the join. When to work the result out is ordinary
code that you write. This is the TypeScript form; the steps are the same in every language.

```ts
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Db } from "./db";
import { postReadingLevels } from "./generated";
import { findPostReadingLevelById } from "./generated/PostReadingLevel.queries";
import { workOutLevel } from "./workOutLevel";

const RULE_VERSION = 1; // raise it when workOutLevel changes

/** Run this when a post's text changes and from a job. Never run it while a page loads. */
export async function refreshReadingLevel(db: Db, postId: number): Promise<void> {
  const text = await readFile(`data/posts/${postId}.md`, "utf8");
  const inputKey = `${RULE_VERSION}:${createHash("sha256").update(text).digest("hex")}`;
  const stored = await findPostReadingLevelById(db, postId);
  if (stored?.inputKey === inputKey) return; // nothing it depends on has changed

  const result = { inputKey, level: await workOutLevel(text), workedOutAt: new Date().toISOString() };
  await db.insert(postReadingLevels).values({ postId, ...result })
    .onConflictDoUpdate({ target: postReadingLevels.postId, set: result });
}
```

- **The key** holds the version of the input (here a hash of the text) and the version of the
  calculation. If the answer differs per person, add what that person may see to the key, and to
  the identity of the stored row. Otherwise one person is shown the result of another.
- **What makes it new again:** call `refreshReadingLevel` where the text is saved. If another
  program writes the text, call it from a job that runs over all posts.
- **What the page shows until then:** the last stored result, or a plain "not worked out yet".

The page reads the stored results with its rows, in one read:

```ts
import type { Db } from "./db";
import { listPosts } from "./generated/Post.queries";

export async function postsPage(db: Db): Promise<string> {
  const rows = await listPosts(db, { limit: 50 }); // the one read of this screen
  return rows
    .map((p) => `${p.title} | ${p.authorName} | ${p.readingLevel ?? "not worked out yet"}`)
    .join("\n");
}
```

Leave `PostReadingLevel` out of the generated write routes: only this code writes it.
