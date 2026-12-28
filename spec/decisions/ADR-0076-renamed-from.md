# ADR-0076: One word for a rename (`@renamedFrom`)

## Status

**Accepted** (2026-12-26). Bundled in `metaobjects-renames` (`spec/metamodel/renames.json`), in the
default provider set of every port under metamodel `1.4` (already claimed, not yet published).

## Context

A model says what is true now. It cannot say what an item was called before, so a tool that compares
the model with something older sees a rename as one thing gone and another thing new. For a database
that is a dropped column and an empty new one: the data is lost.

Until now `meta migrate` took the missing fact as flags (`--rename-column`, `--rename-table`,
`--on-ambiguous`). A flag is typed once, by one person, for one database. The next database compared
with the same model needs it again, and nothing in the repository says so.

A rename is also not a database idea. A topic, a document collection, a published field and a file
name are renamed too. One word for each store (`@formerColumn`, `@formerTable`, `@formerTopic`)
would grow with every provider.

## Decision

### 1. One attribute, on any item

`@renamedFrom` is a map from a kind of name to the old value of that name:

```yaml
"@renamedFrom": { name: "acme::crm::Customer.email" }
"@renamedFrom": { name: "acme::crm::Customer.email, acme::crm::Customer.mail" }
"@renamedFrom": { name: "acme::crm::Customer.email", column: "public.customers.e_mail" }
```

It cannot be derived (ADR-0023): the old name is in no other part of the model.

- **Keys.** `name` is the item's own name. Any other key is an attribute of the item that holds a
  name.
- **Values.** One string. Old names are separated by commas and their order means nothing. Spaces
  round a comma are dropped. A part that holds a dot or a comma goes in double quotes. A list is
  refused: Java's map attribute is text to text, so a list would not survive the trip in every port.
- **Old names are written in full.** `pkg::Object` for an object, `pkg::Object.member` for a member,
  and the form the attribute declares for the rest. The schema is always written, `public` when the
  model names none. Which database it is in comes from `@resource`, never from this text.
- **Read only where it is written** (ADR-0039). A rename is a fact about the node that declares it.

### 2. An attribute says that it holds a name

One optional key in the definition format, `names`, beside `ref`:

```json
{ "type": "attr", "subType": "string", "name": "column", "min": 0, "max": 1,
  "names": { "form": "schema.table.column" } }
```

`form` is the full form of an old name. The number of labels is the number of parts an old value
must have, and the labels are printed in errors. This is definition data, not a word in a user's
model. A project's own provider marks its attribute the same way, and `@renamedFrom` then accepts it
with no change to MetaObjects. The registry manifest carries `names`, so `registry-conformance`
holds every port to it.

Marked in 1.4.0: `@column` (`schema.table.column`), `@table` (`schema.table`), `@view`
(`schema.view`) and `@collectionName` (`collection`).

### 3. Load checks, the same in every port

| Check | Code |
|---|---|
| The value is a map of key to one non-empty string. | `ERR_BAD_ATTR_VALUE` |
| Each key is `name`, or a marked attribute registered for this item. The message lists the legal keys. | `ERR_BAD_ATTR_VALUE` |
| Each old name has the full form of its key. The message prints the form, and the full spelling when the model gives it. | `ERR_BAD_ATTR_VALUE` |
| An old `name` names no item of the same type that exists now, and no two items claim it. An old value of another key is not the item's present value, and no two items of the same type claim it. | `ERR_RENAMED_FROM_IN_USE` |
| A member's old `name` is a member of its own object, by the object's present or old name. | `ERR_RENAMED_FROM_OTHER_OWNER` |

Whether an old column or table is still in a database is not a loader question.

### 4. What a tool does with it

An entry is used only when the new name is missing and the old one is present. So one line serves
every database, whichever of the old names it has, and leaving the line costs nothing. It must go in
one case: the old name is in use again, and then the loader refuses.

- **`meta migrate` renames** a column, a table, a view and a schema that the model says were renamed,
  before it compares anything else, and keeps the rows.
- **A drop beside an add is refused** when no line explains it. The message prints the exact line to
  add, and the `--allow drop-column:<name>` that deletes the data instead. The database names of a
  schema file (format 5) carry the model item each came from, so the message can name the field.
- **Every other kind of name** gets the advisory `WARN_RENAMED_FROM_NOT_APPLIED`, in `meta migrate`
  and in every port's `verify`. It never fails a build. A tool that renames topics, collections or
  stored documents can be added later and read the same line.

The flags `--rename-column`, `--rename-table` and `--on-ambiguous` still work, with a deprecation
notice.

## Consequences

- A rename is reviewed in the same diff as the change that needs it, and every environment gets it.
- Schema files are written in format 5. Format 4 still loads. An older `meta` cannot read format 5.
- The earlier rule in `docs/features/migrations-and-drift.md`, that a rename is deliberately not
  metadata, is reversed. The reason given there was that a rename is a fact about one migration. It
  is a fact about the item, true for every database that has not caught up.
- A provider author who adds an attribute that holds a name should mark it. An unmarked one is
  refused as a key, with the list of legal keys.

## Alternatives rejected

- **One attribute for each store.** The vocabulary grows with each provider, and an author must know
  the store to record a rename of the model.
- **A list of old names.** See above: it does not load the same in every port.
- **An attribute per marked name (`@column.renamedFrom`).** A new grammar for attribute names, in
  every loader and in both file formats.
- **Guessing a rename from similar names or types.** A wrong guess is lost data or a wrong column.
