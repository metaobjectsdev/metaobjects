# The doors of `@jsonName`

A field may have another name in JSON (`@jsonName`, [ADR-0079](../../../spec/decisions/ADR-0079-json-name.md)).
Inside generated code a value has the model's names, outside it has the JSON names, and the two are
exchanged in one place per language, at the border. A **door** is a place where a value crosses that
border. This folder sends the same swapped names through every door in every language.

| Door | Direction |
|---|---|
| `body` | A request body comes in |
| `reply` | A reply goes out, each row by its own subtype, without its secrets |
| `query-word` | `filter`, `sort`, `or`/`and` and paging words come in |
| `error-path` | The path of an issue goes out |
| `file-or-text` | A CSV header goes out, the JSON reply of a language model comes in. XML tags and template words are model names already |

## Files

- `meta.json`: the one model. Every JSON name is the model name of another field, so a name that is not
  converted gives a wrong value and not an error. Two subtypes share the model name `span` under different
  JSON names, two share the JSON name `mark` for different fields, and one of those is a secret.
- `cases.json`: the cases every language runs. `seed` and `views` describe the database first.
- `screens.json`: the cases of the browser packages, which only TypeScript generates.
- `screens-groups.json`: an overlay on `meta.json` that puts fields in groups, because a grouped form, list
  or record is drawn by other templates than a plain one. The screens cases run with it and without it.
- `language.json`: the cases of one language, each with its `language`.
- `templates/`: the body the template cases render.

`seed`, `stored`, `received`, `value`, `payload` and `row` are in **model names**. `body`, `reply`,
`sent` and `paths` are in **JSON names**. A runner needs no other rule to know which name to expect.

## A case

`name`, `door`, `kind`, and `faults` (the numbers of the faults this case was written for). A case of
the kind `http` starts from a fresh seed and sends its `requests` in order. `settings` holds project
settings the case needs instead of the usual ones.

| Key of a request | Meaning |
|---|---|
| `method`, `path`, `body`, `status` | What is sent, and the status that comes back |
| `reply` | The whole reply. A member that is null may be written or left out. `"$any"` takes any value that is there |
| `partial` | `reply` holds only some members of the reply, or of each of its rows |
| `absent`, `absentPerRow` | Keys that must not be in the reply, not even as null |
| `notReply` | Members that must not have this value |
| `ids` | `[key, values]`: the value of `key` in each row, in order |
| `envelope` | The reply is `{rows, …}`: `ids` of its rows, and `total` |
| `keepNext` | `$next` in a later path is this reply's `next` |
| `anyOrder` | The rows are compared after sorting by this key |
| `paths` | Each of these paths is among the `issues[].path` of the reply |
| `text`, `textHas` | The reply as text, or parts of it |
| `stored` | `{object, row}`: what the repository received, or the row the database holds afterwards |
| `received` | `{operation, input}`: what the body of a declared operation received |

The other kinds: `parse` reads a model's reply, `output-format` looks at the format a prompt asks for,
`render` renders a template, `api-pages` looks for both names on a generated API page, `security-tests`
looks at the bodies the generated security tests send, and `copied-generators` copies every generator
the language ships, generates this model with the copies and compiles the result.

A case in `language.json` may carry its own `requests`, which only that language runs. The kind
`hand-written` carries its own `model`: `create`, `patch` and `input` are sent to the generated service, and
`seen` lists what a hand-written policy and event hook were handed, with its `rows` in model names.

Three rules of the [API contract](../../../docs/features/api-contract.md) decide what a body case expects:

- A `@secret` field in a body is ignored: it is not stored and not refused.
- On a subtype's route, a JSON name that only a sibling subtype has is dropped. A key that is no
  subtype's JSON name is unknown, and the answer is 400.
- An undeclared member of a nested value is dropped, so a nested model name shows up as a missing
  required member.

## A new door

`fixtures/generator-registry-conformance/registry.json` names the case of every generator in
`jsonDoor`, or says why it has none. Each language checks that the name is a case of this folder that
its own run proves, and compares the routes that exist with the routes the run called. So a generator
without a case fails, and a route without a case fails. A route that only answers 405 has no door.
