# Provider definition files and the reference facet

A provider's vocabulary is data. Each core provider is one JSON file under
[`metamodel/`](metamodel/), and each independent pack keeps its own under
`packs/<name>/metamodel/` (ADR-0069). Every port reads the same files: it lowers each type,
attribute and child rule onto its registry, and its code supplies only what data cannot say
(factories and imperative validators). This page is the normative description of that file
format, and [`metamodel-definition.schema.json`](metamodel-definition.schema.json) is its JSON
Schema. The TypeScript types are `ProviderDefinition`, `TypeDef`, `ExtendDef` and `ChildDef` in
`server/typescript/packages/metadata/src/provider-data.ts`.

The schema is held to the files by
`server/typescript/packages/metadata/test/definition-schema.test.ts`, which validates every file
in `spec/metamodel/` against it unchanged.

## The file

| Key | Meaning |
|---|---|
| `provider` | The owning provider id. It groups documentation pages, and the registry records it as the owner of each attribute the file registers (ADR-0062). |
| `types` | The types this provider registers. One entry may be the universal `*.*` entry, whose named `attr` children are common attributes accepted on every node. |
| `extends` | Attributes and child rules this provider adds to types another provider registered. `subType` is one subtype, a list, or `*` for every registered subtype. |

A **type entry** carries `type`, `subType` and `description`, and optionally `dataType`, `rules`,
`example`, `whenToUse`, `ports`, `implementedIn`, `children`, `parents`, `extendsBase`,
`maxOccurs` and `defaultName`. Their meanings are documented on `TypeDef`.

A **child entry** is one item of a type's unified `children` list. `type: "attr"` declares an
attribute: its `subType` is the attribute's value type (one, never a list), `max` is 1, and a
list-valued attribute sets `isArray: true`. Any other `type` declares a structural child, with
full cardinality (`min`, `max`, `null` for unbounded) and one subtype, a list, or `*`. An
attribute may also carry `default`, `allowedValues`, `ports` and `implementedIn`, and, when it
is a reference, `ref`, or, when it holds a name of its own item, `names`.

## The reference facet

A **reference attribute** holds the name of another node. The `ref` facet on its child entry
says what that node must be. With it, "a `grant.rdb` may only name a `resource.rdb`" is one line
of data, and every port's loader enforces it without code of its own for each pack.

```json
{ "type": "attr", "subType": "string", "name": "resource", "min": 1, "max": 1,
  "description": "The resource this grant is on.",
  "ref": {
    "targetType": "resource",
    "targetSubTypes": ["rdb"],
    "sameSystem": true,
    "wrongSystemCode": "ERR_GRANT_CROSSES_SYSTEM"
  } }
```

| Key | Required | Meaning |
|---|---|---|
| `targetType` | yes | The type the value must resolve to: one type, or a list of two or more distinct types when the value may resolve to any of them (`["organization", "system"]`). Never `*`, and a list never contains `*`. |
| `targetSubTypes` | no | The subtypes the value may resolve to, whichever listed type it resolves to. Absent: any. Never empty, never `*`. |
| `fieldPath` | no, default `false` | The value is `Target.field`: the reference resolves `Target`, and the last dotted segment names a field of it that this facet does not resolve. Only for a top-level target, and never with `sameSystem`. `identity.reference @references` has this shape. |
| `sameSystem` | no, default `false` | The target must be in the same system as the node that declares the attribute (below). |
| `within` | no | The name of another reference attribute of the same node. The value is then a bare child name of the node that attribute resolves to, never a path: `grant.api @operations` names operations of the API its `@api` names. `targetType` is the child's type. Never with `fieldPath` or `sameSystem`. |
| `errorCode` | no | The code raised when the value does not resolve or resolves to the wrong kind. Absent: `ERR_REF_UNRESOLVED` and `ERR_REF_WRONG_KIND`. |
| `wrongSystemCode` | when `sameSystem` is `true` | The code raised when `sameSystem` fails. Present only when `sameSystem` is `true`. |

Rules on where the facet may appear:

- Only on an attribute (`type: "attr"`) whose value type is `string`. When the attribute is
  list-valued (`isArray: true`), every element is a reference and is checked on its own.
- In a `types` entry or an `extends` entry alike. A provider may make another provider's
  attribute a reference only by owning that attribute (ADR-0062).
- Error codes are loader codes (`ERR_` and upper case). A code a provider names is the
  provider's to document; the two default codes and every code core uses are in
  `fixtures/conformance/ERROR-CODES.json`.

**Existing references keep their codes.** Core's four older references are declared with the
facet in the definition files: `relationship.* @objectRef` raises `ERR_INVALID_RELATIONSHIP`
(`relationship.json`), `identity.reference @references` raises `ERR_INVALID_REFERENCE`
(`identity.json`, with `fieldPath`), and `field.object` and `field.map @objectRef` raise
`ERR_UNRESOLVED_OBJECT_REF` (`field.json`). They were declared in each port's code before 1.4.0;
each names its old code in `errorCode`, so no fixture or adopter sees a different code. The two
default codes apply to references that are new with the facet.

**The manifest.** The registry manifest (`fixtures/registry-conformance/`) writes `ref` on an
attribute only when the attribute has one, after `ports` and before `description`. Its keys come
in the table's order: `targetType` (a string for one type, a sorted list for several), `targetSubTypes` (sorted), `fieldPath` and `sameSystem` (each
only when `true`), `within` (only when present), then `errorCode` and `wrongSystemCode` (each only when present). A registry with no facet writes the manifest it
writes today, byte for byte, so a port can learn to read the facet before any definition file
uses it.

## The name facet

Some attributes hold a **name of the item they are written on**: a field's `@column`, a source's
`@table`, a topic an application's own provider registers. The `names` facet on the child entry
says so. It sits beside `ref`, which says that the attribute holds a reference to another item.

```json
{ "type": "attr", "subType": "string", "name": "column", "min": 0, "max": 1,
  "names": { "form": "schema.table.column" },
  "description": "Physical column name for this field." }
```

| Key | Required | Meaning |
|---|---|---|
| `form` | yes | The full form of an old name: labels (letters and digits) joined by dots. An old value has one part for each label, and the loader prints the labels when a value has another number of parts. |

The facet does one thing. It makes the attribute's name a legal key of `@renamedFrom` on that
item (ADR-0076), and `form` is how an old value under that key is written. A provider's own
attribute works the same way with no change to MetaObjects: a topic attribute that writes
`"names": { "form": "topic" }` can be renamed with `"@renamedFrom": { "topic": "orders" }`.
The key `name`, the item's own name, needs no mark.

- Only on a single-valued attribute whose value type is `string`, and never together with `ref`.
- In a `types` entry or an `extends` entry alike. A provider written in code sets the same
  property on the attribute's schema.
- The manifest writes `names` on an attribute only when the attribute has one, after `ref` and
  before `description`.

Marked in the core files: `@column` (`schema.table.column`), `@table` (`schema.table`), `@view`
(`schema.view`) and `@collectionName` (`collection`). A name that nothing outside the model
reads by its old value, such as `@sequenceName`, is not marked.

## How a reference is looked up

The facet's lookup builds on two rules every port already follows: ADR-0059 §2 (a reference
splits into an owner and a dotted child tail; the owner resolves by its form, and a bare owner
is package-local under ADR-0042) and ADR-0029's child addressing (a package qualifies only the
top-level node; each later dotted segment is a child's bare name). It adds two things: the
lookup is **typed by the facet**, and a bare name may be found **inside the referrer's own
containers**.

1. **Kind-typed final segment.** The last segment of the path matches only nodes of
   `targetType`, or of any type in it when it is a list. A role and an app in one system may
   both be named `api`: `runsAs: api` finds the role, because `runsAs` targets `role`, and
   `app: Parcels.api` finds the app. Names are unique per type within one parent, so the final
   segment finds at most one node of each target type under a given parent. Inside a system the
   loader enforces it: a second child of the same type and name but another subtype is
   `ERR_DUPLICATE_NAME`, where a redeclaration of the same subtype merges as anywhere else. When the facet lists
   several types and nodes of two of them share the name at the step that finds the target
   (under one container, or under one top-level key), the value is ambiguous: it does not
   resolve, and the loader raises `errorCode`, else `ERR_REF_UNRESOLVED`, naming both nodes.
   `heldBy: tidewell::Tidewell`, where the package holds both an organization and a system
   named `Tidewell`, is ambiguous; a nearer container's match still shadows a farther one.

2. **Intermediate segments match by name.** Each segment before the last matches a child by
   name, of any type. If two children of one parent share that name (an app and a role both
   named `api`), the step is ambiguous and the reference does not resolve. Nothing today
   addresses a node through a child that shares its name with a sibling. A child a node
   inherits through `extends` is a child of that node for this walk: `Ledger.clerk` reaches
   the `clerk` that `Ledger` inherits from `Parcels`, and for `sameSystem` that target is in
   `Ledger`, the system the path went through.

3. **Qualified and dotted values.** A value with `::` or a dot resolves exactly as ADR-0059 §2
   says, with the final segment typed as in rule 1: `pkg::Parcels.db`, `Parcels.db`,
   `EU.EuWest`. `Parcels.db` is the system `Parcels` in the referrer's package (or at root), then
   its child `db` of type `targetType`. The owner of a dotted value matches a top-level node by
   name, of any type. If top-level nodes of two types share the owner's key (a template and a
   system both named `acme::Shared`), the owner is ambiguous and the value does not resolve,
   even when only one of them has the named child.

4. **Bare values look in the referrer's containers first.** A bare value (no `::`, no dot) is
   looked for among the children of each container of the referrer, nearest first, up to and
   including the referrer's top-level node. At each container only a child of `targetType`
   counts (a child of any listed type, when `targetType` is a list), and the first one found is
   the target. When no container has one, the value resolves
   as a top-level node under ADR-0042 (the referrer's package, else root). So a `grant.rdb`
   under `role.service api` under `system.software Parcels` reads `resource: db` as
   `Parcels.db`. An `object` is always top-level and no container ever holds one, so the four
   existing `object` references resolve exactly as they do today. A `fieldPath` value names a
   top-level target, so its lookup skips the containers.

5. **Which package the referrer is in** is ADR-0059 §3's: the package of the top-level node
   that physically declares the attribute. A reference inherited through `extends` means what
   it meant where it was written.

6. **Untyped lookup, for the error code only.** When the typed lookup of rules 1 to 4 finds no
   node, the resolver repeats the lookup along the same order (the same containers nearest first
   and then the top level for a bare value, or the same qualified or dotted path), with the final
   segment matching a node of any type. A container child and the top-level fallback both count.
   Any same-named node found this way means the value names the wrong kind of node. The untyped
   lookup never supplies a target.

7. **Canonical spelling.** The resolver records the target and rewrites the value to its
   canonical spelling (ADR-0059 §5-§6). A target found inside a container is written as its
   top-level owner's canonical name plus the child path: `runsAs: api` under the system
   `quillhaven::parcels::Parcels` is written `quillhaven::parcels::Parcels.api`. The path is
   the one the lookup walked, not the target's physical parents, so `Ledger.clerk` for an
   inherited `clerk` stays `pkg::Ledger.clerk`. A `fieldPath` value keeps its field segment.
   The canonical value must look up the same target from the same node. When it would not
   (an intermediate segment shared by two children, a top-level key shared by nodes of two
   types, an unnamed container, or a root-level `::db` that would become a bare `db` a
   container child shadows), the value is kept exactly as written.

## What the loader checks, in order

For each value of an attribute that carries the facet, after the tree has loaded and before
references are bound (ADR-0059 §5):

| Step | The check | Code when it fails |
|---|---|---|
| 1 | The typed lookup (rules 1 to 4) finds one node of `targetType` (of a listed type, when it is a list) | When it finds two of different listed types under one name (rule 1): `errorCode`, else `ERR_REF_UNRESOLVED`. When it finds none, the untyped lookup (rule 6) runs. It finds a same-named node: `errorCode`, else `ERR_REF_WRONG_KIND`. It finds none: `errorCode`, else `ERR_REF_UNRESOLVED` |
| 2 | The node's subtype is in `targetSubTypes`, when the facet lists them | `errorCode`, else `ERR_REF_WRONG_KIND` |
| 3 | `sameSystem`: the target is in the declaring node's system | `wrongSystemCode` |

Two worked cases. They are normative:

| Case | Model | Code |
|---|---|---|
| a | `runsAs: db` on an app under `system.software Parcels`. `Parcels` has a `resource.rdb db` and no `role db`. | `ERR_REF_WRONG_KIND` |
| b | `runsAs: nobody`. No node named `nobody` exists in the referrer's containers or at the top level. | `ERR_REF_UNRESOLVED` |

These two cases are the conformance fixtures `error-ref-wrong-kind-runsas` (a) and
`error-ref-unresolved-runsas` (b).

A value raises at most one error, the first that fails. Each step's message names the attribute,
the value as written and, for steps 2 and 3, what was found (its type, subtype and system).

**The system of a node** is its nearest ancestor, or the node itself, whose type is `system`.
For a reference target, the ancestors are the nodes the lookup path went through, not the
target's physical parents. A target reached through an inherited child belongs to the system the
lookup path names: `Ledger.clerk`, where `Ledger` inherits `clerk` from `Parcels`, is in
`Ledger`, not in `Parcels`.
For `sameSystem`, the declaring node's system and the target's system must be the same node.
A declaring node with no system fails step 3, because a reference that must stay inside a system
cannot be declared outside one. Core registers the `system` type from 1.4.0 (ADR-0070). The
systems vocabulary sets `sameSystem` on `app @runsAs` (`ERR_RUNSAS_OTHER_SYSTEM`), on every
resource grant's `@resource` (`ERR_GRANT_CROSSES_SYSTEM`) and on `@credential` of a role, a
`grant.api` or a store grant (`ERR_CREDENTIAL_OTHER_SYSTEM`).

**A value that names a credential.** When `targetType` is or lists `credential` and the value
does not resolve, the `ERR_REF_UNRESOLVED` message also says how to declare one: a
`credential.secret` child of the system, named here, with the key's name in its store kept in
the settings (`credentials`, keyed by the credential's fully qualified name). A value written
before the credential type, the key's name itself (`keys/LARKSPUR_API_KEY`), gets that message.

## A reference inside another (`within`)

A facet with `within` checks a value against the children of the node another reference
attribute of the same node resolves to. It replaces the lookup of rules 1 to 4: the value is a
bare child name, looked up only among that node's effective children (inherited through
`extends` included), and it is never rewritten.

| Step | The check | Code when it fails |
|---|---|---|
| 1 | The attribute `within` names has a value that resolves | none: when it is absent or does not resolve, nothing here is checked, because that attribute's own facet reports it |
| 2 | A child of that node has the value's name and is of `targetType` (and of `targetSubTypes`, when listed) | A same-named child of another kind: `errorCode`, else `ERR_REF_WRONG_KIND`. None: `errorCode`, else `ERR_REF_UNRESOLVED`, and the message lists the children it does declare |

The systems vocabulary sets `within: "api"` on `grant.api @operations`
(`ERR_GRANT_OPERATION_UNKNOWN`), so a grant can name only operations its API declares
(`error-grant-operation-unknown`).

## What the facet does not do

- It does not make an attribute required. `min` does that, and an absent attribute is the
  required-attribute check's error, not the facet's.
- It checks references the loader can decide from the loaded model alone. A rule that needs the
  whole model (an API with exactly one provider) or the settings is a `meta verify` rule, not a
  facet (ADR-0070, call 16).
- It does not cover references whose grammar names members as well as nodes
  (`@implementedBy`), which the requirement gate resolves separately (ADR-0059 §4).

## Status

The format and the schema are specified here. The four core references above use `ref`, and so
does the systems vocabulary (`spec/metamodel/systems.json`, provider `metaobjects-systems-core`,
ADR-0070): `system.* @owner` names an `organization`, `role.token @heldBy` an `organization` or a
`system`, `app.* @runsAs` a `role.service`, and `role.* @memberOf` a `role.group`, all with the
default codes. `@heldBy` is the first facet with a list of target types (ADR-0070, call 9).

Ports whose spec reader reads and enforces `ref`: TypeScript, C#, Java, Kotlin, Python, Rust.
Each reads the four core references from the definition files (in Rust, from its vendored copy in
`data/metamodel/`) and declares none of them in code.

The two default codes are in `fixtures/conformance/ERROR-CODES.json` and its
vendored Rust copy, and in the TypeScript, Python, Java (Kotlin shares it) and C# error-code
catalogs. Rust lists only the codes it raises, so its reader change adds them there. The two
worked cases are the conformance fixtures `error-ref-wrong-kind-runsas` and
`error-ref-unresolved-runsas`, added with the systems vocabulary, the first new vocabulary to use
the facet. The list form is proved by `ref-target-type-list-heldby` (a token held by an
organization and one held by a system load), `error-ref-wrong-kind-heldby` (a token held by a
resource) and `error-ref-ambiguous-heldby` (an organization and a system share the name).
