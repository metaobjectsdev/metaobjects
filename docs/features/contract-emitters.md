# Contract emitters: `contract-schema` and `openapi`

_`jsonSchemaFile()` and `openApiFile()`: write the model's wire contract as plain JSON Schema 2020-12
and OpenAPI 3.1, so a consumer in any language can work from a standard document instead of a fourth
hand-kept source of truth._

**Status:** TypeScript reference helpers, shipped since `1.3.0` (FR-022;
[ADR-0034](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md) Amendment 10). They are listed
by `meta gen --list`, imported from `@metaobjectsdev/codegen-ts/generators` to run as shipped, copied
with `meta eject contract-schema openapi` to change them, and checked by `meta verify --codegen`. They
are not core: what MetaObjects guarantees is the model, and a generator that writes files into your
repo is a helper you can copy and own. They add no vocabulary and no runtime: the files import nothing.

**What they do.** `contract-schema` writes a JSON Schema for each object's read, create and update
shapes, and on request a strict subset for structured output. `openapi` writes one document for the
generated REST surface and the operations an `api.operational` declares, with those shapes as its
components. Both state what the routes in every
port actually send and take, under the project's [`wire` setting](api-contract.md#the-wire-setting).

**What they do not do.** They generate no client and no server, and they do not validate anything at
runtime. Run openapi-generator, Kiota or orval on the document for a client. The protobuf emitter in
the [design](../superpowers/specs/2026-06-11-fr-022-contract-emitters-design.md) is not built, and no
release is planned for it.

**Entirely opt-in.** `meta init` wires no generator. A project that does not list them gets no file.

## Wiring

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { jsonSchemaFile, openApiFile } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  apiPrefix: "/api",
  generators: [
    jsonSchemaFile(),
    jsonSchemaFile({ profile: "strict", filter: (obj) => obj.name === "SupportTicket" }),
    openApiFile({ title: "Shop API", version: "2.1.0" }),
  ],
});
```

List `jsonSchemaFile()` twice to get both profiles. Commit what they write, like any generated file:
`meta verify --codegen` re-runs them and fails when a file is stale, so the contract cannot drift from
the model.

### Options

| Generator | Option | Default | |
|---|---|---|---|
| both | `filter` | every object | Narrow what is covered. An object a kept one references stays, so a `$ref` never dangles. |
| both | `target` | the default target | The named output target the files land under. |
| `jsonSchemaFile` | `profile` | `"canonical"` | `"strict"` writes the structured-output subset. |
| `jsonSchemaFile` | `maxIntegerEnumValues` | `16` | Strict profile only: the widest `field.int` range written as an `enum` of its values. `0` turns it off. |
| `openApiFile` | `title`, `version`, `description` | `API`, `0.0.0`, none | The document's `info`. |
| `openApiFile` | `servers`, `securitySchemes`, `security` | none | Passed through untouched. See [Security](#security-and-servers). |
| `openApiFile` | `expose` | what the routes generators declare, else every verb | The verbs your routes mount. Needed when another port generates them. |

## What it writes

```
<outDir>/
├── openapi.json
└── schemas/acme/commerce/
    ├── Order.schema.json           # what a read answers
    ├── Order.create.schema.json    # what a create takes
    ├── Order.update.schema.json    # what an update takes
    ├── Order.strict.schema.json    # with profile: "strict"
    └── Address.schema.json         # a value object: read and create shapes only
```

Schemas reference one another by relative `$ref`, so any validator loads the directory as it is. In
the document, the same shapes are `Order`, `OrderCreate` and `OrderUpdate` under `components.schemas`,
alongside `OrderList`, `OrderPage` and `ApiError`.

A projection and a report are read-only, so they have a read shape only.

### Why three shapes

A read, a create and an update differ in what is required and what may be null, and one schema with
`readOnly` and `writeOnly` could state neither correctly.

| Shape | Required | Optional fields | Left out |
|---|---|---|---|
| read | every key | present, and `null` when empty | a credential (`@secret: true` or deprecated `view.password`) |
| create | `@required` fields | may be left out, may not be `null` | server-set fields, a generated key, `@formExclude`, credentials, a pinned TPH discriminator |
| update | none | may be left out, and `null` clears them | server-set fields, `@formExclude`, credentials, a TPH discriminator |

A nested value object in a write takes the target's create shape. A column several TPH subtypes
declare is one column, so a credential or `@formExclude` on one declaration holds on every subtype
that has it, as it does in the routes.

## Types

Each field is what [the REST contract](api-contract.md#type-encodings-tier-1-invariant) says it sends.

| Field | JSON Schema |
|---|---|
| `field.int` | `integer`, `format: int32` |
| `field.long` | `integer`, `format: int64`. A JSON number, not a string |
| `field.currency` | `integer`, `format: int64`, with the ISO code in `description` |
| `field.double`, `field.float` | `number`, `format: double` / `float` |
| `field.boolean` | `boolean` |
| `field.date` | `string`, `format: date` |
| `field.time` | `string`, a `pattern`. RFC 3339 `time` demands an offset, which this type has not got |
| `field.timestamp` | A read is `format: date-time`. A write or a filter also takes a value with no offset, read as UTC, so it is a `pattern`. With `@localTime`, a `pattern` with no offset everywhere |
| `field.uuid` | `string`, `format: uuid` |
| `field.uri`, `field.inet` | `format: uri`, or either of `ipv4` and `ipv6`. With `@lenient`, a plain `string` |
| `field.enum` | `string`, `enum` |
| `field.string` | `string`. `@stringFormat` adds `format: email` / `hostname`, and a `@dbColumnType: jsonb` bag is `{}` |
| `field.object` | a `$ref` to the target |
| `field.decimal` | see below |

Length and range validators become `minLength`, `maxLength`, `minimum`, `maximum` and `pattern`.

### Set the wire form if you publish a contract

Two things on the wire depend on the server's language unless the project fixes them, and the schemas
say exactly that.

| Setting | Value | A read in the schema |
|---|---|---|
| `wire.decimals` | `"string"` | a string holding the canonical pattern |
| `wire.decimals` | default | `["string", "number"]`, since each language writes its own form |
| `wire.nullMembers` | `"omit"` | a value object's optional member is absent, and not nullable |
| `wire.nullMembers` | `"emit"` | the member is always present, and nullable |
| `wire.nullMembers` | default | absent or `null` |

A project that publishes this contract should fix both in `.metaobjects/config.json`, because a client
generated from `["string", "number"]` has to handle two types:

```json
{ "wire": { "decimals": "string", "nullMembers": "omit" } }
```

A write takes a decimal as a string or a number in every setting. A top-level optional field is
always written, as `null`, in every setting.

## The strict profile

`profile: "strict"` writes one self-contained `<Name>.strict.schema.json` per object, for a model to
fill in: OpenAI strict mode, Anthropic structured outputs, an MCP `inputSchema`. It is the intersection
of what those hosts accept.

- It covers the create shape, or the read shape where there is none.
- Every property is `required`, and an optional one is `["T", "null"]`.
- Every object has `additionalProperties: false`, and every `$ref` is inlined.
- It holds no `$schema` or `$id`. `format`, `pattern` and bounds move into `description` as prose.
- A `field.int` whose declared range (`validator.numeric` with both `@min` and `@max`) holds at most 16
  values is an integer `enum` of those values, so a host that enforces enums keeps the model inside the
  range. A wider range stays prose. `maxIntegerEnumValues` moves the limit. A `field.long` or a
  `field.currency` always stays prose.

What the subset cannot state is refused, not dropped, because a schema narrowed in silence gives a
model a different contract from the one you declared. A map, an open object, a recursive type or a
reference to a polymorphic TPH base reached through a read shape, that is, from an object with no
create shape, stops the run with `ERR_CONTRACT_STRICT_UNREPRESENTABLE`, naming the path. Leave that
object out with `filter`. A reference from a create shape inlines the base's own create fields. A TPH
base gets no strict file of its own, because each of its subtypes has one.

## The OpenAPI document

It covers what the generated routes serve: the CRUD paths, the bracketed filter grammar with each
field's allowed operators, `sort`, `limit`, `offset` and `withCount`, M:N traversal, TPH polymorphic
and per-subtype mounts, projections, reports (with the `format` parameter when `report-export` is
wired), the operations an `api.operational` declares, and the error envelope.

It also states what the routes do beyond the happy path:

- **Page size.** A list's `limit` parameter always carries `default` and `maximum`, and its
  description names the `400 limit_too_large` answer: from `api.pagination` when set, else the
  cross-port defaults `default: 50` and `maximum: 1000` ([api-contract.md](api-contract.md#sort--pagination)).
  A report keeps its own row cap and states neither.
- **Undeclared body keys.** A create, `PUT` or `PATCH` body description says an undeclared key is
  refused with `400 unknown_fields` (the default) or dropped under `api.unknownFields: drop`.
  The shapes stay open: the server still drops a declared key a client may not set, such as the
  generated key, so a client that echoes back a row it read keeps working.
- **Validation issues.** `ApiError` carries `issues` (every problem, as `code`, `path` and
  `message`), `fields` (the undeclared keys) and `maxLimit`.
- **Read-only resources.** A projection or a report has no write operations, and each of its
  operations says a write answers `405 method_not_allowed`.
- **Search and the combinators.** A list whose row has a text field `?search` matches (a
  `@filterable` plain string or string-backed enum, never a uuid or an int-backed enum) takes a
  `search` parameter whose description names those fields. A list with any filter also takes
  `filter[or]` and `filter[and]`, each one `deepObject` parameter: a branch nests, which a query
  parameter's schema cannot spell, so the description gives the grammar and the nesting cap of five
  ([api-contract.md](api-contract.md), "The list query: search, combinators and refusals").

A list answers an array, or `{ rows, total }` with `withCount=1`, so its response is a `oneOf` of
`<Name>List` and `<Name>Page`.

### Declared operations

The commands and queries an `api.operational` declares (ADR-0066) are in the document at the
method and path the `service-routes` generator mounts them on: a `binding.rest`'s, else `GET` for a
query and `POST` for a command under `/<collection>/{key}/<operation>` or `/<collection>/<operation>`.
Each one's `operationId` is the operation's name, its tag is the API's name, and its description is
the operation's `description`.

- **Input.** A `GET` or `DELETE` takes the `@inputRef` value object's fields as query parameters;
  any other method takes its create shape as the body. When the input borrows the target's key, the
  key is the path parameter, and the body is `<Operation>Request`: the input without the key. When
  it borrows the key as a list, there is no path parameter and the body is the whole input.
- **Output.** `200` with the `@outputRef` shape, an array of it for a `@many` query. A command with
  no output answers `204`. A `@many` query also takes the list routes' `filter`, `sort`, `limit` and
  `offset`, which its body is handed.
- **Refusals.** `400` for input that is malformed or has an undeclared key, and for a key the column
  cannot hold; `403 forbidden` when the operation has a `@permission`; `404` when it is keyed or takes a
  list of the target's keys. Every
  command has a `409`, whose examples are the codes the model declares: `invalid_transition` and
  `transition_condition_failed` for a command with `@transitions`, then each of its `@errors`. The
  code stays an open string, because a hook may refuse with a code of its own and the database
  answers `constraint_violation`.
- **Bearer.** When a `grant.api` gives a role the API, each of its operations names the `bearer`
  scheme, `@public` ones included (`@public` waives the permission check, not authentication), and
  `components.securitySchemes.bearer` is an HTTP bearer scheme whose description names the
  credentials the grants declare (a grant's `@credential`, else its role's). A scheme of the same
  name passed in `securitySchemes` replaces it.
- **Guarded CRUD.** Under `api.guard: required`, every derived CRUD route carries `security`, `401`
  and `403`. The rule is in [api-contract](api-contract.md#guarded-crud-routes-apiguard-adr-0066-amendment-1).

An operation bound to the method and path of a CRUD route, or to another operation's, stops the run
with `ERR_CONTRACT_NAME_COLLISION`, and so does an operation named like a CRUD route's
`operationId`. The commands a lifecycle derives for its unclaimed transitions are not in the
document yet.

The document covers the whole model, narrowed by `filter` and the project's `scope`. It never depends
on the run: `meta gen Author` writes the same bytes as a full `meta gen`.

### Security and servers

Authentication and deployment are facts about your application, and the model is shared across both,
so they are options:

```ts
openApiFile({
  title: "Shop API",
  version: "2.1.0",
  servers: [{ url: "https://api.example.com" }],
  securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
  security: [{ bearer: [] }],
});
```

### Left out on purpose

- The `default` keyword: a default belongs to the database or to `@autoSet`, and is not on the wire.
- `readOnly` and `writeOnly`: the shapes are separate.
- 405 answers as operations: a verb a read-only surface does not serve is absent from the document,
  and the surface's operations say so in prose.
- Routes you wrote by hand. Eject `openapi` and add them in `buildOpenApiDocument` if you want them
  documented.

## Other ports

The output depends on the model and the `wire` setting, and never on the server's language, so there
is one engine and every project runs it through the Node `meta` CLI. All six ports answer the same
REST contract, so the document is right for all of them.

A Java, Kotlin, Python, C# or Rust project lists the generators in a `metaobjects.config.ts` beside its
model and passes `expose`, because that run cannot see the routes another port generates:

```ts
openApiFile({ title: "Shop API", version: "2.1.0", expose: ["list", "get", "create", "update"] });
```

## Check a change against the last release

Compare the document at your last tag with the one at `HEAD`. A new optional field passes, and a
removed field or filter fails: [Check an API change against the last release](../recipes/check-api-against-last-release.md).

## How it is checked

- **The corpus.** [`fixtures/contract-conformance/`](../../fixtures/contract-conformance/) holds golden
  trees for each model shape and wire setting, and the refusals.
- **Stock validators.** Each schema compiles in strict Ajv, each strict file holds to the subset, and
  each document passes the OpenAPI 3.1 specification's own schema.
- **Real traffic.** Each exchange in the TypeScript generated API lanes is held to the golden
  document: the route and status must be documented, a 2xx request must be one it accepts, and the
  response must match. A server and a document that drift apart fail there.
- **oasdiff.** A test runs real oasdiff over two emitted documents.

## Errors

| Code | Meaning | Fix |
|---|---|---|
| `ERR_CONTRACT_NAME_COLLISION` | Two things would take one component name, such as an object `OrderCreate` beside the create shape of `Order`, one `operationId`, such as the `tags` traversal of `Post` beside an object `PostTags`, or one method and path, such as a declared operation bound to the list route of an object | Rename one, or leave one out with `filter` |
| `ERR_CONTRACT_STRICT_UNREPRESENTABLE` | The strict subset cannot state an object | Leave it out of the strict entry with `filter` |
