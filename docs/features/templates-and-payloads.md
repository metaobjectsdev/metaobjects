# Templates and payloads (FR-004)

The **fourth pillar** of MetaObjects: making LLM prompt construction (and any other
rendered text artifact — emails, exports, docs, `llms.txt`) a first-class metamodel
capability. A **template** is a typed pair: a logical reference to the prompt /
output text (resolved at runtime by a provider, never inlined in metadata) and a
**payload value-object** that declares exactly what shape of data the template
expects.

This buys four guarantees:

1. **Drift detection** — a renamed field on the source entity breaks the build
   (`Renderer.verify` reports it), not silently degrades a prompt.
2. **Snapshot-testability** — `(payload VO, resolved text) → string` is a pure
   function; pin the rendered output as a fixture.
3. **Cache-stability** — a whitespace change can't silently break exact-prefix
   prompt-cache hits because the rendered output is byte-identical across runs and
   across language ports.
4. **Cross-language conformance** — a Python eval renders exactly what the Java
   production server sends.

The vocabulary is `template.*` (the renderable unit) over a declared payload
shape — an `object.value`, or (since #210) a **sourceless** `object.projection`.
Mustache is the default template engine in every port: it has the only published
cross-language spec + conformance suite. Python and TypeScript also render **Jinja**
bodies, chosen by the file's extension and held to the same payload check (see
[Jinja templates](#jinja-templates-python-and-typescript), ADR-0061).

## Two template subtypes — the axis is DIRECTION

A template subtype does not say what the text is *about*; it says which way the text
travels. That is [ADR-0052](../../spec/decisions/ADR-0052-template-direction-outbound-vs-inbound.md).

| Subtype | Direction | Use case | Generates |
|---|---|---|---|
| `template.prompt` | outbound, and (optionally) inbound | LLM-targeted | The payload record + the render handle. Declaring `@responseRef` additionally generates the response record, the response-format fragment, the parser-on-receipt and the tolerant extractor. |
| `template.output` | outbound only | Email / docs / config / export | The payload record + the render helper. **Never a parser** — nothing reads a reply to a document. |

Both carry the same generic attributes:

| Attr | Required | Purpose |
|---|---|---|
| `@payloadRef` | yes | The `object.value` — or sourceless `object.projection` (#210) — declaring the shape this template RENDERS |
| `@textRef` | yes | The 2-layer logical reference `group/source` resolved by a provider |
| `@format` | no | `text` / `html` / `xml` / `csv` / `json` / `markdown` / `spreadsheet` — the syntax of the rendered BODY; drives the escaper. Default: `text`. |
| `@maxChars` | no | Build-time size budget |
| `@owner` | no | Governance attribute |
| `@since` | no | Governance attribute |

`template.prompt` additionally carries `@maxTokens`, `@requiredSlots`, `@model`, and the
inbound half:

| Attr | Required | Purpose |
|---|---|---|
| `@responseRef` | no | The payload target a model's REPLY is parsed into. Its presence IS the request for the whole inbound tier. |
| `@responseFormat` | no | `json` \| `xml` — the syntax of the REPLY. Default: `json`. |
| `@promptStyle` | no | `guide` \| `inline` \| `exampleOnly` — how the response-format fragment teaches the shape |

> **`@format` and `@responseFormat` are two different facts, not two shapes of one.**
> `@format` is the syntax of the question you send; `@responseFormat`
> ([ADR-0053](../../spec/decisions/ADR-0053-inbound-response-format.md)) is the syntax of
> the answer you expect. A plain-text prompt asking for a JSON object is the common case,
> and the pre-ADR-0052 tier read `@format` for both — so that prompt got a strict parser
> and no tolerant extract, while an `@format: markdown` document got a generated
> `JSON.parse` over rendered prose.
>
> Leaving `@responseRef` off is how you say "this prompt's reply is not machine-read."

## Payload fields are declared

A payload is an `object.value` — or a **sourceless** `object.projection`
(#210: no `source.*` child, own or inherited) — whose fields DECLARE the
payload's shape; a prompt's payload is a typed projection you author, so
payload bloat shows up as a diff. Every port's payload codegen is **declared-type-authoritative
(#270)**: a field's generated type comes only from its declared `field.<subType>`
+ `isArray` + `@objectRef`, and a nested payload is a declared `field.object
@objectRef` to another `object.value` (`isArray: true` for a list). An `origin.*`
child on a payload field is **ignored for typing** — it never changes the
generated type, nullability, or the nested-payload set. The caller supplies the
field values at render time.

Derivation and assembly belong to **projections** (`object.projection`), which
carry the origin vocabulary — `origin.passthrough`, `origin.aggregate` (incl.
the `any` / `all` quantifiers and the `collect` array rollup), `origin.computed`
(a closed `@expr` grammar) and `origin.first` (#195) — see
[source-kinds.md](source-kinds.md). #210 draws the host line hard: a
value-hosted field may carry **only `origin.passthrough`** (FR-015 parameter
lineage); the assembly origins (`aggregate` / `computed` / `collection` /
`first`) on an `object.value` fail load with `ERR_SUBTYPE_RULE_VIOLATION`. An
origin-declared payload lives on a **sourceless projection** instead, and
`@payloadRef` / `@responseRef` accept it at the template level. Nested payload
targets (a payload field's `field.object @objectRef`) stay value-only.

## A prompt's payload may not reach a credential

A `template.prompt` sends its payload to an LLM. So a model whose prompt payload reaches a credential field
does not load, in any port, and every build that loads the model fails:

```
ERR_PROMPT_PAYLOAD_CREDENTIAL: template "supportPrompt" @payloadRef "demo::SupportPayload" reaches the
credential field "Account.passwordHash" at "hash": a secret field cannot be sent to an LLM in a declared
prompt. Take "hash" out of the payload.
```

A credential is a field with `@secret: true` or, deprecated, a `view.password`
([api-contract.md](api-contract.md#credentials-and-excluded-fields)). The rule follows typed links only, never a
field's name or the prompt text. It follows:

- the payload's own fields, and the fields and marks it inherits through `extends`;
- the object a `field.object` or `field.map` holds, at any depth;
- the field a value is copied from: `origin.passthrough`, `origin.first`, and an `origin.aggregate` that is a
  `min`, `max` or `collect`, or a `sum` of a `field.currency`, through any number of origins. A whole object that
  is copied or collected is checked member by member, by name.

Take the field out of the payload. There is no setting that allows it. A prompt that needs to know whether a secret
is set can carry a boolean from `origin.computed`.

The rule does **not** cover:

- a value derived from a credential: an `origin.computed` expression, an `origin.function` argument, or a `count`,
  `avg`, `any`, `all` or non-currency `sum`;
- a `view.password` without `@secret` declared on a value object's member. That view only masks a form input there,
  and `WARN_CREDENTIAL_BY_VIEW` names the member. Mark it `@secret` and the rule applies. A member that `extends` a
  credential declared outside a value object, such as an entity field, is a credential;
- a `template.output` or a `template.toolcall`;
- text a program puts in a prompt itself, and what it writes to a log.

An object that a payload reaches by two paths is reported at the first one.

## Authoring

The named example: a `WelcomePrompt` greets an `Author` by name and includes
their post count + the first 3 post titles.

### Canonical JSON

```json
{
  "metadata.root": {
    "package": "acme::blog",
    "children": [
      {
        "object.value": {
          "name": "WelcomePayload",
          "children": [
            { "field.string": { "name": "displayName" } },
            { "field.long":   { "name": "postCount" } },
            { "field.object": { "name": "posts", "@objectRef": "PostSummary",
              "isArray": true } }
          ]
        }
      },
      {
        "object.value": {
          "name": "PostSummary",
          "children": [
            { "field.string": { "name": "title" } }
          ]
        }
      },
      {
        "template.prompt": {
          "name": "WelcomePrompt",
          "@payloadRef": "WelcomePayload",
          "@textRef": "lobby/welcome",
          "@format": "xml",
          "@maxTokens": 500
        }
      }
    ]
  }
}
```

### Sigil-free YAML

```yaml
metadata:
  package: acme::blog
  children:
    - object.value:
        name: WelcomePayload
        children:
          - field.string:
              name: displayName
          - field.long:
              name: postCount
          - field.object:
              name: posts
              objectRef: PostSummary
              isArray: true

    - object.value:
        name: PostSummary
        children:
          - field.string:
              name: title

    - template.prompt:
        name: WelcomePrompt
        payloadRef: WelcomePayload
        textRef: lobby/welcome
        format: xml
        maxTokens: 500
```

## Provider-resolved text

`@textRef` is a 2-layer logical reference `group/source` (folder/file ·
table/key · collection/document). At runtime, a configured provider resolves the
reference to the actual template text:

- **`FilesystemProvider`** — L1 = folder, L2 = file. The default for dev.
- **`InMemoryProvider`** — a `Map<String,String>`. Test-only.
- **`ClasspathResourceProvider`** — Java/Kotlin: resolves through `getResourceAsStream`.

A consumer can ship their own provider (RDB / Neo4j / Qdrant) — the engine takes
the `Provider` interface and delegates. Locale, A/B, dynamic, and evolutionary
prompts all live behind the provider seam without touching metadata.

## Jinja templates (Python and TypeScript)

A template body may be a Jinja file instead of a Mustache one: `prompts/lobby/welcome.jinja`
(or `.j2`, or `.jinja2`) beside, or instead of, `welcome.mustache`. Nothing in the metadata
changes: `@textRef` is still `lobby/welcome`, and the engine comes from the file
([ADR-0061](../../spec/decisions/ADR-0061-per-port-template-engines.md)). Python renders it
with jinja2 (`pip install "metaobjects[jinja]"`), TypeScript with nunjucks, which
`@metaobjectsdev/render` depends on.

- **Lookup.** `FilesystemProvider` reads `<ref>.mustache` first, then `.jinja`, `.j2` and
  `.jinja2`, and reports which engine the file it found is for. Given one explicit
  extension, it reads only that one. An in-memory provider takes the engine as an option
  (`new InMemoryProvider(map, { engine: "jinja" })`, `InMemoryProvider(map, engine="jinja")`),
  and `render` and `verify` both accept an explicit `engine`.
- **The same check.** `verify`, and the render-helper generator at codegen time, check every
  payload reference a Jinja body makes against the payload value object. They walk the
  parsed template: `{{ user.name }}` is checked per segment, `{% for p in posts %}` binds `p`
  to the element's fields, `set` / macro parameters / loop targets are locals, filter
  arguments are checked (and so is an element attribute a filter names, as in
  `join(", ", "title")`), and a literal `include` / `import` / `extends` is followed
  through the provider. A drifted reference is `ERR_VAR_NOT_ON_PAYLOAD`, as for Mustache.
- **Nothing passes unchecked.** A reference the check cannot settle without running the
  template (`user[key]`, `{% include name %}`) is `ERR_TEMPLATE_NOT_STATIC`. A body that does
  not parse — or that uses a filter or test the render engine does not know — is
  `ERR_TEMPLATE_SYNTAX`, and its finding names the template, the line and the name.
- **At runtime too.** A generated render helper over a Jinja body passes the engine and the
  payload field tree to `render`, so a body that drifted after the build is refused when it
  is rendered.
- **Escaping.** `@format` drives escaping exactly as for Mustache: every `{{ … }}` value goes
  through that format's escaper, and `| safe` bypasses it. What a macro, a `call` block or a
  block `set` renders is already escaped, and printing it does not escape it again.
- **One engine per include chain.** A Mustache body includes Mustache partials, and a Jinja
  body includes Jinja templates. A partial whose file is the other engine's is refused with
  `ERR_TEMPLATE_ENGINE_UNSUPPORTED`, in `verify` and at render time, rather than spliced in
  as text the including engine would misread.
- **Java, Kotlin, C# and Rust do not render Jinja.** Their providers refuse a Jinja-only body with
  `ERR_TEMPLATE_ENGINE_UNSUPPORTED`, and their `verify` reports it on that template, so a
  model that needs those ports keeps its bodies in Mustache.

```jinja
{# prompts/lobby/welcome.jinja #}
Hi {{ displayName | title }}, you have {{ postCount }} posts.
{% for p in posts %}- {{ p.title }}
{% endfor %}
```

Python and TypeScript render the shared Jinja vocabulary identically
(`fixtures/jinja-render-conformance/`), and both raise `ERR_VAR_NOT_ON_PAYLOAD` on a printed name
the payload lacks — including engine globals (`range`, `dict`, `lipsum`, `cycler`, `joiner`,
`namespace`), which remain callable as functions (`range(3)`, `cycler(...)`, `joiner(...)`) and
yield to payload fields of the same name — while a present null prints empty. Outside it the two engines differ: an empty
list is
false in jinja2 and true in nunjucks (write `{% if items | length %}`), a printed list or dict
is engine-specific text, and Python-only syntax (`{% with %}`, `True`) does
not run in nunjucks. Looping over a null value renders nothing in nunjucks and fails the
render in jinja2 (guard it with `{% if items %}`). A string filter such as `upper` over
already-escaped text (a `{% filter upper %}` block in an html render) keeps it escaped once in
jinja2 and escapes it again in nunjucks. The Mustache-only accessors (`has<Field>`, `-first`, `-last`) are not
added for a Jinja body; use `{% if field %}` and `loop.first` / `loop.last`.

### A template name must be a field of the data

In both engines and in every port, a name resolves only to a field of the data given to the render:

- A map or JSON object offers its keys.
- An object of your own class offers what its classes declare: properties, getters, fields and
  methods without arguments.
- A string, number, date or other value of the language itself has no fields. A list has its
  items and its `length`; a map entry, pair or tuple has its parts.

Any other name is absent: printing it raises `ERR_VAR_NOT_ON_PAYLOAD`, and a section or an `{% if %}`
over it is false. In a Jinja body this covers a method call on such a value too: `name.upper()` and
`user.items()` are refused by the render and reported by `verify`. Use a filter
(`{{ name | upper }}`, `{% for k, v in user | dictsort %}`), or put the finished value in the payload.
A filter or test name must be a registered one; any other fails the render — and `verify`
reports it first, as an `ERR_TEMPLATE_SYNTAX` naming the template, the line and the name.

## The rendered output

For the `lobby/welcome` template:

```mustache
<prompt>
<author name="{{displayName}}" posts="{{postCount}}"/>
<posts>
{{#posts}}
  <post title="{{title}}"/>
{{/posts}}
</posts>
</prompt>
```

…and a payload `{ displayName: "Ada", postCount: 12, posts: [{title: "Hello"},
{title: "Mustache"}, {title: "Prompts"}] }`, every port renders **byte-identical**:

```xml
<prompt>
<author name="Ada" posts="12"/>
<posts>
  <post title="Hello"/>
  <post title="Mustache"/>
  <post title="Prompts"/>
</posts>
</prompt>
```

## List separators and emptiness

A template needs a separator between list items and a way to ask "is there anything here", and
neither needs a payload field the caller computes.

- **Separator — `-last`.** Every object element of a collection carries a derived boolean, so
  `{{#tags}}{{name}}{{^-last}}, {{/-last}}{{/tags}}` renders `a, b, c` with no `last` flag in
  the payload. The name starts with `-`, which no field name can, and it is an ordinary Mustache
  tag name, so the template is still valid Mustache and any Mustache tool parses it. An authored
  member of the same name wins. A nested list keeps its own position, independent of the list
  around it.
- **Emptiness — `has<Field>`.** `{{#hasTags}}…{{/hasTags}}` / `{{^hasTags}}…{{/hasTags}}` is
  derived from the field `tags` (string: non-blank, collection: non-empty, object: present).
  `{{#tags}}` over an empty list already renders nothing; `hasTags` is for the block that
  surrounds the loop, a heading or a wrapper element.

Both work the same whatever shape the payload arrives in: a map or plain object, or the port's
typed payload (a TypeScript class instance, a C# object with or without `[JsonPropertyName]`, a
Java record or getter-based bean, a Kotlin data class, a Pydantic model). The same data renders
the same bytes.

**Where `-last` is available.** `meta verify --templates` accepts `-last` only when the
innermost enclosing section over a LIST iterates objects. Anything else is reported as
`ERR_VAR_NOT_ON_PAYLOAD`:

| Where `-last` appears | Verdict |
|---|---|
| Inside `{{#posts}}`, a list of objects | accepted |
| Inside a scalar conditional or a single nested object within that list (`{{#posts}}{{#note}}…{{/note}}{{/posts}}`) | accepted: those sections do not iterate, so the post's position is still the one in reach |
| Inside `{{#labels}}`, a list of scalars | reported: a scalar element has nowhere to carry a key. Give the list an object element instead |
| Inside a list of scalars nested in a list of objects (`{{#posts}}{{#labels}}…{{/labels}}{{/posts}}`) | reported: the lookup would fall through to the POST's position and separate the labels wrongly |
| At the top level, or inside a section over a single object that no list encloses | reported |

A template that verify accepts renders correctly; that is the rule the table follows. Output of a
template that does not use `-last` is byte-for-byte what it was.

## What each port generates

### TypeScript

`@metaobjectsdev/render` ships the render engine + verify. Payload-VO codegen is
shared with the projection codegen path (the payload is an `object.value` or a
sourceless `object.projection`, #210).

`FilesystemProvider` is Node-only, so it lives on the `@metaobjectsdev/render/providers`
subpath; the package root (`render`, `verify`, `InMemoryProvider`, `extract`) stays
browser-safe.

```ts
import { render } from "@metaobjectsdev/render";
import { FilesystemProvider } from "@metaobjectsdev/render/providers";

// "lobby/welcome" → ./prompts/lobby/welcome.mustache
const out: string = render({
  ref: "lobby/welcome",
  payload: { displayName: "Ada", postCount: 12, posts: [{ title: "Hello" }] },
  provider: new FilesystemProvider("./prompts"),
  format: "xml",
});
```

### Java

`metaobjects-render` ships `Renderer` + `Provider` (Classpath, Filesystem,
InMemory) + `Verify`. The payload is the value object's own Java 21 `record`, emitted
by `SpringValueObjectGenerator` (in `metaobjects-codegen-spring`) in the value object's
package (ADR-0056) — the template tier declares no copy. Host code may also pass a
`Map<String,Object>` to the renderer if it doesn't want the generated type; either way
`{{#hasPosts}}` resolves, because the renderer derives `has<Field>` for a record too.

```java
import com.metaobjects.render.*;

Provider provider = new FilesystemProvider(Path.of("./prompts"));
String out = Renderer.render(RenderRequest.builder()
    .ref("lobby/welcome")
    .payload(new WelcomePayload("Ada", 12L, List.of(new PostSummary("Hello"))))
    .provider(provider)
    .format("xml")
    .build());
```

```java
// generated/acme/blog/WelcomePayload.java  (bean-validation annotations elided)
public record WelcomePayload(
    String displayName,
    Long postCount,
    @Valid java.util.List<PostSummary> posts
) {}

// generated/acme/blog/PostSummary.java
public record PostSummary(String title) {}
```

### Kotlin

`metaobjects-metadata-ktx` wraps `Renderer` in an idiomatic Kotlin builder. The payload
is the value object's own data class, emitted by `KotlinEntityGenerator` (in
`codegen-kotlin`) in the value object's package (ADR-0056).

```kotlin
import com.metaobjects.metadata.ktx.render
import com.metaobjects.render.FilesystemProvider
import java.nio.file.Path

val out = render {
    ref = "lobby/welcome"
    payload = WelcomePayload(
        displayName = "Ada",
        postCount = 12,
        posts = listOf(PostSummary("Hello")),
    )
    provider = FilesystemProvider(Path.of("./prompts"))
    format = "xml"
}
```

```kotlin
// generated/acme/blog/WelcomePayload.kt
data class WelcomePayload(
    val displayName: String? = null,
    val postCount: Long? = null,
    val posts: List<PostSummary>? = null,
)

// generated/acme/blog/PostSummary.kt
data class PostSummary(val title: String? = null)
```

### C#

`MetaObjects.Render` ships the render engine + verify. The payload is the value
object's own POCO, emitted by `EntityGenerator` in `MetaObjects.Codegen` (ADR-0056; for
this model `class WelcomePayload` / `class PostSummary` in `<Vo>.g.cs`), with PascalCase
properties carrying each metadata field name in `[JsonPropertyName]`. The renderer reads
the POCO through those wire names, so `{{displayName}}` resolves against `DisplayName`.
A responding prompt's `@responseRef` type is likewise that value object's POCO. You can
still hand the renderer a plain object/array graph instead:

```csharp
using MetaObjects.Render;

var provider = new FilesystemProvider("./prompts");
var payload = new Dictionary<string, object?>
{
    ["displayName"] = "Ada",
    ["postCount"] = 12,
    ["posts"] = new[] { new Dictionary<string, object?> { ["title"] = "Hello" } },
};

string output = Renderer.Render(new RenderRequest
{
    Ref = "lobby/welcome",
    Payload = payload,
    Provider = provider,
    Format = "xml",
});
```

### Python

`metaobjects.render` ships the Mustache engine, Jinja through the `jinja` extra
([Jinja templates](#jinja-templates-python-and-typescript)), and `Verify`. The Python loader
recognizes `template.*` + `origin.*`. The payload is the value object's own Pydantic
`BaseModel`, emitted by the `entity` generator as `<Name>.py` (ADR-0056), so a consumer
can render from that model or from a plain `dict` — the engine reads a model through its
JSON-mode dump.

`render` takes a `RenderRequest` (only `payload` + `provider` are required; `ref`
defaults to `None`, `format` to `"text"`):

```python
from metaobjects.render import FilesystemProvider
from metaobjects.render.renderer import render, RenderRequest

out = render(RenderRequest(
    payload={
        "displayName": "Ada",
        "postCount": 12,
        "posts": [{"title": "Hello"}],
    },
    provider=FilesystemProvider("./prompts"),
    ref="lobby/welcome",
    format="xml",
))
```

## Response parsing (FR-006)

Symmetric story for the reverse direction: for every `template.prompt` declaring
`@responseRef`, codegen emits a typed parser that turns a model's reply (raw text) into
that shape. The gate is `@responseRef` PRESENCE, never a format value — declaring a
response shape IS the request for a parser. See
[ADR-0052](../../spec/decisions/ADR-0052-template-direction-outbound-vs-inbound.md) for
the direction rule, [ADR-0010](../../spec/decisions/ADR-0010-template-output-parser-codegen.md)
for the cross-port principle and [FR-006](../superpowers/specs/2026-05-25-fr6-template-output-parser-codegen.md)
for the design.

A responding prompt therefore carries TWO declared shapes: the `@payloadRef` request it
renders outbound, and the `@responseRef` reply it parses. They are usually different —
the question and the answer rarely have the same fields. Each is a value object, and
each value object's type is generated once, by the port's value-object generator
(ADR-0056) — the template tier references it and never declares a copy.

### Cross-port API

Each port emits the parser in its idiomatic shape — throw-only by default, plus a
Result-style "safe" variant where the language has an idiomatic precedent:

| Port | Throwing API | Result-style API | Substrate |
|---|---|---|---|
| TypeScript | `parseXxx(text): T` | `safeParseXxx(text)` → `{ success, data \| error }` | Zod |
| C# | `XxxParser.Parse(string): T` | `XxxParser.TryParse(text, out T, out string)` → `bool` | `System.Text.Json` |
| Python | `parse_xxx(text: str) -> T` | — (Pythonic norm is throw-only; consumers `try/except`) | Pydantic v2 |
| Kotlin | `XxxParser.parseXxx(text): TResponse` | `XxxParser.safeParseXxx(text): Result<TResponse>` | Jackson (`jackson-module-kotlin`) |
| Java | `XxxParser.parse(text): TPayload` (throws `JsonProcessingException`) | — (throw-only; the FR-010 `extractLenient(loader, text)` tolerant-extraction variant ships alongside `parse()`) | Jackson `ObjectMapper` (`SpringOutputParserGenerator`) |

The throwing API matches the substrate's native deserialization exception
(Zod `ZodError`, `JsonException`, `ValidationError`, `JsonProcessingException` on
both JVM ports). The Result-style API wraps the throwing API and
does not throw on validation failure. All six shipped ports satisfy the same
conformance fixtures
([`template-prompt-response-json`](../../fixtures/conformance/template-prompt-response-json/)
and its `-xml` sibling).

**The strict tier is JSON-only.** An `@responseFormat: xml` reply gets the tolerant
extract and nothing strict — not for want of an XML reader (the render package ships a
forgiving one) but because strict all-or-nothing semantics layered over a REPAIRING
parser is incoherent: it would raise or accept based on how much repair happened, which
is not a contract anyone can reason about.

**A raw model reply goes to the tolerant extract, not the strict parse.** The strict
parse expects the reply to BE the JSON document, so a chat reply that wraps it — `Sure!`
followed by a fenced JSON block — fails it (TypeScript: `invalid JSON: Unexpected token
'S'`). Keep the strict parse for a provider's structured-output / JSON mode. The tolerant
extract strips the prose and fences, repairs what it can, and returns the recovered data
with a per-field report rather than throwing on a bad reply. It reads the live metadata, so
it takes a loaded root as well as the text: in TypeScript it is
`extractLenient<Name>WithLoader(root, text, opts?)` → `ExtractionResult<<Vo>Extracted>`
(there is no text-only `extractLenient<Name>(text)`), and it throws only when `root` does
not declare the response value object — a setup error, not a reply error. `orThrow(result)`
from `@metaobjectsdev/render` turns a lost `@required` field into an `ExtractError`. The
other ports' names are in the prompts skill's per-language references.

### Consumer-side usage (Kotlin example)

```kotlin
import acme.ai.NpcBrief              // the @payloadRef value object's own data class
import acme.ai.prompts.NpcResponseParser
import com.metaobjects.metadata.ktx.render

// 1. Render the prompt
val promptText = render {
    ref = "ai/npc-prompt"
    payload = NpcBrief(scenario = "tavern-encounter", playerLevel = 4)
    provider = FilesystemProvider(Path.of("./prompts"))
}

// 2. Call your LLM provider (out of scope — pick your client)
val llmResponse: String = myLlmClient.complete(promptText)

// 3. Parse the response
val npc = NpcResponseParser.parseNpcResponse(llmResponse)         // throws
val safe = NpcResponseParser.safeParseNpcResponse(llmResponse)    // Result<NpcReply>
safe.onSuccess { npc -> /* use it */ }.onFailure { ex -> /* log */ }
```

TS, C#, and Python follow the same three-step pattern — render the prompt
via the existing engine, call the LLM client (provider-agnostic — codegen
does NOT emit provider-side schema artifacts), then parse the response with
the generated parser.

### Generated file naming

| Port | File | Class/module |
|---|---|---|
| TypeScript | `<PromptName>.response.ts` | `parse<PromptName>` + `safeParse<PromptName>` functions |
| C# | `<PromptName>.response.cs` | `static class <PromptName>Parser` |
| Python | `<prompt_name>_response_parser.py` | `parse_<prompt_name>` function |
| Kotlin | `<PromptShortName>Parser.kt` | `object <PromptShortName>Parser` (in the prompt's `<pkg>.prompts` package) |
| Java | `<PromptShortName>Parser.java` | `final class <PromptShortName>Parser` |

The parser imports the `@responseRef` value object's own type rather than redeclaring
it — the same type in every port's sense of the word (ADR-0056): TS `entityFile()`'s
interface, C# `EntityGenerator`'s POCO, Java `SpringValueObjectGenerator`'s record,
Kotlin `KotlinEntityGenerator`'s data class, Python `entity`'s `BaseModel`. So wire the
value-object generator whenever you wire the parser. Only what the TEMPLATE owns — the
parser, the render function, the output-format fragment, the extractor — is named after
the template. The tolerant tier's all-nullable mirror is named after the value object
(`<Vo>Extracted`).

**When another run already generates the reply type**, declare its files as a *reference
source* (`{ "path": "replies", "reference": true }` in `sources`; `<referenceSources>` in
Maven). The reply type loads, so `@responseRef` resolves, and no value-object generator emits
it — the parser imports the type the other run generates, by the same name. See
[metadata-sources.md](metadata-sources.md#reference-sources--loaded-to-resolve-against-never-generated).

`meta verify` walks both subtypes, catching payload ↔ template drift at build time.

**On malformed metadata, generators behave slightly differently** — TS throws
from `renderOutputParser` (aborts the run); C# / Python / Kotlin warn and skip
the malformed template (the run continues, the affected parser file is not
emitted). In practice the loader's template-validation pass rejects malformed
`@payloadRef` declarations before codegen runs, so this divergence is not
user-visible under normal flow; it only matters for defensive paths in
custom embedding scenarios. Tracked as a cross-port consistency item.

### Reading the extraction report — and one sharp edge

Parsing a model's answer is best-effort, so the parser returns a value **and** an
`ExtractionReport` classifying every field it could not populate:

| verdict | meaning |
|---|---|
| `EXTRACTED` | the document answered it |
| `DEFAULTED` | the document did **not** answer it; the value came from the field's `@default` |
| `LOST_OPTIONAL` | absent, no default, not required |
| `LOST_REQUIRED` | absent, no default, and **required** |
| `MALFORMED` | present but unusable |

The strict gate fails when a `@required` field is **unusable** — `LOST_REQUIRED`, or
`MALFORMED` (the model answered it, but with a value that could not be coerced: an enum
member the field does not declare, `"high"` for an int, a cut-off value). Both leave the
field without a value, so neither may come back as `null` in a payload typed non-null. The
report names the two sets separately — `lostRequired()` and `malformedRequired()` (with
`hasLostRequired()` / `hasMalformedRequired()`) — and the generated extractor, the trace
helper, and every port's `orThrow` / `dataOrThrow` fail on either. A malformed **optional**
field is only noted in `malformed()`; the lenient tier (`extractLenient…`) never throws, and
its all-nullable mirror carries `null` for any unusable field. The accessors are
`malformedRequired()` / `hasMalformedRequired()` in TS, Java/Kotlin and C#
(`MalformedRequired()` / `HasMalformedRequired()`), and `malformed_required()` /
`has_malformed_required()` in Python; the thrown error carries both lists.

> **A `@default` satisfies `@required`.** An absent field carrying a `@default` is filled
> and classified `DEFAULTED` — so it is **never** `LOST_REQUIRED`, and it can never make
> the generated guard fire.
>
> That is deliberate (a default *is* an answer), but the consequence is easy to miss:
> **declaring a `@default` switches off loss detection for that field.** And it propagates
> through `extends` — adding an innocuous `@default` to a shared *abstract* field silently
> disables loss detection for **every field that inherits it**. A value the model never gave
> you then becomes indistinguishable from one it did: no exception, no warning, a
> healthy-looking log line.
>
> When an absent answer must not be mistaken for a given one, check
> **`hasDefaultedRequired()` / `defaultedRequired()`** alongside `hasLostRequired()`. It names
> exactly the required fields the document failed to answer and that were silently filled:
>
> ```ts
> const { data, report } = parseTriage(raw);
> if (report.hasLostRequired() || report.hasDefaultedRequired()) {
>   // the model did not actually answer everything we required
> }
> ```
>
> (`defaulted()` lists every defaulted field, required or not.) The same accessors exist in
> every port: `defaultedRequired()` / `hasDefaultedRequired()` in TS, Java/Kotlin and C#,
> and `defaulted_required()` / `has_defaulted_required()` in Python.

Note the same reasoning applies to anything you hand-write **downstream** of the parser.
The report is a complete account of what survived *the parser* — a hand-written mapper that
turns an absent value into a plausible one (`Boolean.TRUE.equals(vo.getFlag())` → `false`)
un-catches what the framework caught. Prefer declaring the default in metadata (where it is
reported) over defaulting in code (where it is not).

### Override surface: `onLocate`, `onField`, `normalizers`, `tolerance`

The tolerant extract has a bounded, three-level override surface, and **every level is
auditable** — using it adds an entry to the extraction report's coercion log, so an override
is never invisible. An adopter who re-implements one of these in application code (a
per-field uppercase normalizer, say) loses that audit trail for nothing — the surface
already covers it.

| Level | Hook / option | Signature | Audited as a coercion with `kind` |
|---|---|---|---|
| document | `onLocate` | `(text, format) -> string \| null` | `"onLocate"` (document-level: empty field path) |
| field | `onField` | `(fieldPath, raw, spec) -> value \| null` | `"onField"` |
| field, by name | `normalizers` | `{ [fieldPathOrName]: raw -> value \| null }` | `"normalizer"` |
| document | `tolerance` | `STRICT \| NORMAL \| LOOSE` | — changes default coercion behavior; not a hook |

`onLocate` and `onField` both return `null`/`None` to mean "fall through to the default
behavior" — `onLocate` to the shipped locator (#363's fenced-then-first-object-with-a-declared-field
rule), `onField` to the default scalar/enum coercion. **Neither hook has a reject channel**: `null`
always means "fall through", never "this is invalid, don't fall back" — there is no way for
`onLocate` to say "I looked, there is no payload here" short of returning a span that extracts to
nothing. **A hook that throws propagates** — it is not swallowed, so a bug in your hook surfaces
as a thrown error rather than a silently degraded extraction.

`onLocate(text, format)` is the newest of the three and the only **document-level** one: it
runs once, before the default locator, receiving the full raw reply and the schema's declared
format. It returns the substring that is the payload — parsed normally afterward (tolerance,
coercion, `normalizers`, and `onField` all still apply to it) — or `null` to accept the
default. The returned text does not need to be a literal substring of the input (the hook may
synthesize it, e.g. to paper over a reply shape no fixed rule should special-case). Reach for
it when the reply's envelope is unusual in a way the generic locator can't know about — a
custom wrapper key, a non-fenced delimiter convention, or choosing among several well-formed
objects by a rule specific to your prompt.

An empty (or all-whitespace) returned span is itself a valid answer — "there was nothing to
extract" — and is treated exactly like an empty reply: the report's `isEmpty()` is set and every
field classifies `LOST_REQUIRED`/`LOST_OPTIONAL`, the same as if the hook had never run. The
audit entry records only the located span's **length** in `to` (and leaves `from` empty) rather
than copying the span's text into the report — the report stays cheap to hold even when the
reply itself is large.

TypeScript:

```ts
const opts: Partial<ExtractOptions> = {
  onLocate: (text, format) => {
    // Unwrap a custom <answer>...</answer> envelope the default locator doesn't know about.
    const m = /<answer>([\s\S]*)<\/answer>/.exec(text);
    return m ? m[1] : null;
  },
};
const { data, report } = extractLenientNpcResponseWithLoader(root, llmResponse, opts);
```

Python:

```python
opts = ExtractOptions(
    on_locate=lambda text, fmt: text.split("ANSWER:", 1)[1] if "ANSWER:" in text else None,
)
```

C#:

```csharp
var opts = ExtractOptions.Defaults() with {
    OnLocate = (text, format) => text.Contains("ANSWER:") ? text.Split("ANSWER:")[1] : null,
};
```

Java (and Kotlin, which drives the same engine):

```java
ExtractOptions opts = ExtractOptions.defaults()
    .withOnLocate((text, format) -> text.contains("ANSWER:") ? text.split("ANSWER:", 2)[1] : null);
```

If you find yourself hand-rolling a payload-location step, a per-field repair, or a
value-uppercasing pass outside the generated extract, check this surface first — the
generated tolerant extractor already threads all three straight to the engine, and each one
leaves a trace in the report that your own code would otherwise have to reconstruct.

## Drift detection: `verify`

For every template, `verify` resolves the text, parses the `{{...}}` references,
and checks each one exists on the payload VO. If a template references
`{{authorName}}` but the payload only has `displayName`, the build fails. A Jinja
body (Python and TypeScript) is checked the same way; see
[Jinja templates](#jinja-templates-python-and-typescript).

**A variable the payload lacks fails at render time, on every render path.** Text edited or
served after codegen that names a variable the payload lacks (`{{nmae}}` for `name`) raises
`ERR_VAR_NOT_ON_PAYLOAD` instead of rendering as an empty string. The engine's `render()` raises
it for a Mustache body in TypeScript, C#, Java (and so Kotlin), Python and Rust (the
`metaobjects-render` crate), and for a Jinja body in TypeScript and Python. A present `null` still renders empty, and a section over an absent name
still renders nothing. The generated render helpers (the `template.output` helper and the
`template.prompt` handle, in all six ports) carry the payload's field tree, so the same miss is
caught in text served after codegen. Passing the field tree to the engine (`verify` in TypeScript,
Java, Kotlin and C#; `verify=` in Python) also checks names against the declared fields. Pinned by
[`fixtures/template-output-render-conformance/runtime-drift/`](../../fixtures/template-output-render-conformance/runtime-drift/),
and by the `render-error-missing-variable` and `render-error-missing-dotted-path` render fixtures.

**The reply is checked too.** For every `template.prompt` carrying `@responseRef`, `verify`
reports `ERR_RESPONSE_UNRESOLVED` (an error) when the reply type has no field a parser could
read, and, for an `@responseFormat: xml` prompt, `ERR_RESPONSE_TAG_UNDECLARED` (a warning)
for each `@requiredTags` tag that names neither the reply type nor any field in its tree. The
body is already held to those tags (`ERR_OUTPUT_TAG_MISSING`); this ties them to the type the
extractor reads, so renaming a reply field without renaming the tag the prompt asks for is
caught. Pinned by [`fixtures/response-verify-conformance/`](../../fixtures/response-verify-conformance/)
in TypeScript, Java (and so Kotlin), C#, Python and Rust.

A bare `verify` also checks generated code and the requirement ledger; name the template
check to run it alone. Java and Python skip this check with a note when no template root is
configured; C# does not skip, and a bare run with no `prompts/` or `templates/` directory
(and no `--templates <root>`) exits 2
([cli.md](cli.md#verify-is-one-verb-with-explicit-subverbs-adr-0021-d2)).

Rust's check reads Mustache bodies only: a body resolving to a `.jinja` / `.j2` file is
reported as `ERR_TEMPLATE_ENGINE_UNSUPPORTED`. Its engine, `verify` in `metaobjects-render`,
is held to `fixtures/verify-conformance/` with no ledgered case.

| Port | Bare command (runs this check) | This check alone |
|---|---|---|
| TypeScript | `meta verify` (bodies under `prompts/`, or the `templates` directory in `metaobjects.config.ts`, or `--prompts <dir>`) | `meta verify --templates` |
| Java | `mvn metaobjects:verify` (needs `-Dmeta.verify.templateRoot`) | `-Dmeta.verify.mode=templates` |
| Kotlin | `mvn metaobjects:verify` (same Maven goal) | `-Dmeta.verify.mode=templates` |
| C# | `dotnet meta verify` (needs a `prompts/` or `templates/` directory, else exits 2) | `dotnet meta verify --templates <root>` |
| Python | `metaobjects verify` (needs `metaobjects.config.yaml` or `--prompts <dir>`) | `metaobjects verify --templates` |
| Rust | `cargo meta verify` (bodies under `prompts/`, or `--prompts <dir>`; a project with no `template.*` node prints nothing) | `cargo meta verify --templates` |

## Determinism contract

- Arrays only for iteration (no object-key iteration — the engine sorts or rejects).
- No locale/number/date formatting in the engine — pre-format on the payload.
- Pinned trailing-newline + Mustache standalone-tag whitespace rules.
- `@format` drives escaping via an engine-owned escaper registry (NOT the
  Mustache lib's default), identical across ports.
- CSV / spreadsheet escapers neutralize leading `= + - @ \t \r` (OWASP CSV-injection guard).

Every rule is conformance-gated by a fixture in
[`fixtures/render-conformance/`](../../fixtures/render-conformance/).

## Verified by

The following conformance fixtures gate this feature's behavior across ports:

**Template subtypes (metamodel)**

- [`fixtures/conformance/template-output-simple/`](../../fixtures/conformance/template-output-simple/) — `template.output` with `@payloadRef` (OUTBOUND only: render, no parser)
- [`fixtures/conformance/template-prompt-simple/`](../../fixtures/conformance/template-prompt-simple/) — `template.prompt` with `@payloadRef`
- [`fixtures/conformance/template-prompt-response-json/`](../../fixtures/conformance/template-prompt-response-json/) — a RESPONDING `template.prompt`: `@responseRef` drives the whole inbound tier
- [`fixtures/conformance/template-prompt-response-xml/`](../../fixtures/conformance/template-prompt-response-xml/) — `@responseFormat: xml` — the tolerant extract, and no strict parser
- [`fixtures/conformance/template-output-and-prompt/`](../../fixtures/conformance/template-output-and-prompt/) — both subtypes coexist on one entity
- [`fixtures/conformance/error-template-payload-ref-unresolved/`](../../fixtures/conformance/error-template-payload-ref-unresolved/) — `@payloadRef` must resolve at load
- `fixtures/conformance/error-prompt-payload-credential-*/` (12) and [`fixtures/conformance/prompt-payload-credential-free/`](../../fixtures/conformance/prompt-payload-credential-free/) — a prompt's payload may not reach a credential
- [`fixtures/conformance/error-template-prompt-missing-payload-ref/`](../../fixtures/conformance/error-template-prompt-missing-payload-ref/) — `template.prompt` requires `@payloadRef`
- [`fixtures/conformance/error-template-required-slot-missing/`](../../fixtures/conformance/error-template-required-slot-missing/) — required slot declarations are checked

**Origins (`origin.*`) — loader vocabulary** (declares derivation lineage; ignored
for payload typing per #270)

- [`fixtures/conformance/origin-passthrough-simple/`](../../fixtures/conformance/origin-passthrough-simple/) — `origin.passthrough` cross-entity field reference
- [`fixtures/conformance/origin-aggregate-count/`](../../fixtures/conformance/origin-aggregate-count/) — `origin.aggregate @agg=count`
- [`fixtures/conformance/origin-aggregate-sum/`](../../fixtures/conformance/origin-aggregate-sum/) — `origin.aggregate @agg=sum`
- [`fixtures/conformance/origin-multi-level-via/`](../../fixtures/conformance/origin-multi-level-via/) — dotted-path `@via` traversal across hops
- [`fixtures/conformance/error-origin-bad-via-path/`](../../fixtures/conformance/error-origin-bad-via-path/) — unresolvable `@via` rejected
- [`fixtures/conformance/origin-parent-relative-refs/`](../../fixtures/conformance/origin-parent-relative-refs/) — `@from`, `@of` and `@via` written `..::Entity.member` (ADR-0059 §2) load to the same model as their `pkg::` twin
- [`fixtures/conformance/error-origin-parent-relative-unresolved/`](../../fixtures/conformance/error-origin-parent-relative-unresolved/) — a `..::` `@from` naming no entity is `ERR_INVALID_ORIGIN`
- [`fixtures/conformance/error-origin-parent-relative-wrong-kind/`](../../fixtures/conformance/error-origin-parent-relative-wrong-kind/) — a `..::` `@via` whose hop names a field, not a relationship or reference, is `ERR_INVALID_ORIGIN`
- [`fixtures/conformance/error-origin-parent-relative-over-drop/`](../../fixtures/conformance/error-origin-parent-relative-over-drop/) — a `..::` path with more parent steps than the referrer's package has segments is `ERR_BAD_ATTR_VALUE` (ADR-0059 §2)
- [`fixtures/conformance/error-origin-via-trailing-dot/`](../../fixtures/conformance/error-origin-via-trailing-dot/) — a `@via` ending in `.`, written `..::` or `pkg::`, is `ERR_INVALID_ORIGIN`, one error per origin
- [`fixtures/conformance/error-origin-bad-aggregate-fn/`](../../fixtures/conformance/error-origin-bad-aggregate-fn/) — unknown `@agg` rejected
- [`fixtures/conformance/error-origin-passthrough-type-mismatch/`](../../fixtures/conformance/error-origin-passthrough-type-mismatch/) — a `passthrough` field whose `field.<subType>` differs from its `@from` source fails with `ERR_PASSTHROUGH_TYPE_MISMATCH`
- [`fixtures/conformance/error-origin-passthrough-array-mismatch/`](../../fixtures/conformance/error-origin-passthrough-array-mismatch/) — a `passthrough` field whose array-ness differs from its `@from` source fails with `ERR_PASSTHROUGH_TYPE_MISMATCH`
- [`fixtures/conformance/origin-passthrough-convert-optout/`](../../fixtures/conformance/origin-passthrough-convert-optout/) — `@convert: true` acknowledges a deliberate type divergence (no cast generated)

**Render engine output (`fixtures/render-conformance/`)** — byte-identical Mustache output across ports, except the two engines' ledgered cases recorded at the end of this section

- [`fixtures/render-conformance/render-example-prompt/`](../../fixtures/render-conformance/render-example-prompt/) — `template.prompt` end-to-end render
- [`fixtures/render-conformance/render-example-email/`](../../fixtures/render-conformance/render-example-email/) — `template.output @format=html` (transactional email)
- [`fixtures/render-conformance/render-example-spreadsheet/`](../../fixtures/render-conformance/render-example-spreadsheet/) — `@format=csv` with header row
- [`fixtures/render-conformance/render-csv-injection/`](../../fixtures/render-conformance/render-csv-injection/) — OWASP CSV-injection escaping (leading `= + - @ \t \r`)

**Render engine semantics** — Mustache-spec behavior pinned cross-port (byte-identical output, the ledgered engine differences recorded below aside)

- [`fixtures/render-conformance/render-dotted-path-lookup/`](../../fixtures/render-conformance/render-dotted-path-lookup/) — `{{a.b.c}}` traversal across nested objects
- [`fixtures/render-conformance/render-error-missing-variable/`](../../fixtures/render-conformance/render-error-missing-variable/) — a `{{name}}` the payload lacks raises `ERR_VAR_NOT_ON_PAYLOAD` (`expected-error.txt`, in place of `expected.txt`)
- [`fixtures/render-conformance/render-error-missing-dotted-path/`](../../fixtures/render-conformance/render-error-missing-dotted-path/) — a dotted path whose leaf the payload lacks raises the same error
- [`fixtures/render-conformance/render-name-not-a-field-section/`](../../fixtures/render-conformance/render-name-not-a-field-section/), [`render-name-not-a-field-parent-context/`](../../fixtures/render-conformance/render-name-not-a-field-parent-context/), [`render-name-is-a-field/`](../../fixtures/render-conformance/render-name-is-a-field/) — a template name must be a field of the data: a section over any other name is falsy, an outer context that has the name answers it, and a field renders whatever it is called
- `fixtures/render-conformance/render-error-name-not-a-field-*/` — fifteen names that are not a field of the data (a variable, a dotted path, a list, a string, a partial) raise `ERR_VAR_NOT_ON_PAYLOAD`
- [`fixtures/render-conformance/render-parent-context-fallthrough/`](../../fixtures/render-conformance/render-parent-context-fallthrough/) — a key missing in the current section falls through to the parent context
- [`fixtures/render-conformance/render-null-shadows-parent/`](../../fixtures/render-conformance/render-null-shadows-parent/) — a key present with `null` in the current section hides an outer key of the same name for `{{x}}`, `{{#x}}` and `{{^x}}`, while an absent key still falls through; a dotted name whose leaf is `null` hides the outer value, and one whose first segment is `null` falls through
- [`fixtures/render-conformance/render-empty-array-falsiness/`](../../fixtures/render-conformance/render-empty-array-falsiness/) — `{{#xs}}…{{/xs}}` over an empty array renders nothing (vs. iterates)
- [`fixtures/render-conformance/render-falsy-values/`](../../fixtures/render-conformance/render-falsy-values/) — `false`, `null`, an empty string and an empty array are falsy for `{{#x}}` sections; a non-empty object renders its body once
- [`fixtures/render-conformance/render-zero-falsiness/`](../../fixtures/render-conformance/render-zero-falsiness/) — `0` is falsy for a section too, as JavaScript truthiness reads it (mustache.js, not the Mustache spec text), and still prints as `0`. NaN is falsy the same way in TypeScript, Java, Kotlin and Python; no JSON payload can carry it, and the C# engine reads NaN as truthy
- [`fixtures/render-conformance/render-shadowed-dotted-prefix/`](../../fixtures/render-conformance/render-shadowed-dotted-prefix/) — a dotted name, printed or as a section, is tried whole against each context from the innermost outward: `{{a.b}}` inside `{{#items}}` falls through to the enclosing context when the item's `a` has no `b`, and a path that reaches a null does not resolve there
- [`fixtures/render-conformance/render-list-length/`](../../fixtures/render-conformance/render-list-length/) — a list's `length` reads as a number: printed, and as a section and an inverted section
- [`fixtures/render-conformance/render-inverted-section/`](../../fixtures/render-conformance/render-inverted-section/) — `{{^x}}…{{/x}}` renders when `x` is falsy/absent
- [`fixtures/render-conformance/render-list-separator/`](../../fixtures/render-conformance/render-list-separator/) — the `-last` positional accessor: `{{^-last}}, {{/-last}}` separators, nested lists, single-element and empty lists, a scalar conditional and a single nested object inside a list, an authored key
- [`fixtures/render-conformance/render-nested-partials/`](../../fixtures/render-conformance/render-nested-partials/) — `{{>partial}}` resolves through the provider, supports nesting
- [`fixtures/render-conformance/render-standalone-tag-stripping/`](../../fixtures/render-conformance/render-standalone-tag-stripping/) — a line containing only a section/partial tag is removed (whitespace + newline)
- [`fixtures/render-conformance/render-standalone-consecutive/`](../../fixtures/render-conformance/render-standalone-consecutive/), [`render-standalone-at-eof/`](../../fixtures/render-conformance/render-standalone-at-eof/), [`render-standalone-indented/`](../../fixtures/render-conformance/render-standalone-indented/) — standalone tags on consecutive lines, on the last line with no line break after it, and indented by spaces or a tab each remove their whole line
- [`fixtures/render-conformance/render-raw-html-bypass/`](../../fixtures/render-conformance/render-raw-html-bypass/) — `{{{x}}}` (or `{{&x}}`) emits raw, unescaped under `@format=html`
- [`fixtures/render-conformance/render-trailing-newline-preservation/`](../../fixtures/render-conformance/render-trailing-newline-preservation/) — final-line newline preserved (prompt-cache stability invariant)
- [`fixtures/render-conformance/render-unicode-multibyte/`](../../fixtures/render-conformance/render-unicode-multibyte/) — multibyte input handled without truncation or re-encoding

Cross-port runner coverage: TS / Java / Kotlin / C# / Python all execute these
via their respective conformance runners (Kotlin on the Java engine), and so does the Rust
`metaobjects-render` crate. See [`docs/CONFORMANCE.md`](../CONFORMANCE.md)
for the per-port pass/skip ledger.

Every port renders every case the same. The C# and Rust runners keep a drift ledger, empty
today: a case an engine reads differently is ledgered rather than skipped, and must still differ
from the baseline, so an engine that comes into agreement fails its runner until the entry leaves
the ledger.

**Jinja bodies (Python and TypeScript, ADR-0061)**

- [`fixtures/jinja-render-conformance/`](../../fixtures/jinja-render-conformance/) — 36 cases: variables, loops, conditionals, `set` and macros, `include` and `import`, filters, html and json escaping (with and without `| escape`), whitespace control, `raw` and comments, plus an include cycle, an unresolved include, a missing variable, names that are not a field of the data, and filter and test names that are not registered. Byte-identical output from jinja2 and nunjucks.
- [`fixtures/jinja-verify-conformance/`](../../fixtures/jinja-verify-conformance/) — 33 cases: the payload check over the parsed template (paths, loop targets, locals, filters, includes, imports, `extends` blocks, `ERR_TEMPLATE_NOT_STATIC`, `ERR_TEMPLATE_SYNTAX` for a body that does not parse or names a filter or test the engine does not know, required slots and tags).

## See also

- [entities.md](entities.md) — `object.value` / sourceless `object.projection` are the payload host types (#210)
- [field-types.md](field-types.md) — fields in payload VOs
- [source-kinds.md](source-kinds.md) — `source.rdb` `@kind: "view"` for materialized payloads (FR-003)
- [migrations-and-drift.md](migrations-and-drift.md) — the verify pillar
- [migrations/value-assembly-origins-and-source-role-shrink.md](migrations/value-assembly-origins-and-source-role-shrink.md) — migrating a pre-#210 payload (assembly origins on a value; nested non-value targets)
- [migrations/template-direction-outbound-vs-inbound.md](migrations/template-direction-outbound-vs-inbound.md) — migrating a pre-ADR-0052 model (`@promptStyle` on an output; the inbound tier moving to `@responseRef`)
- [migrations/value-object-types-are-generated-once.md](migrations/value-object-types-are-generated-once.md) — migrating generated code from the removed `payload` tier to the value objects' own types (ADR-0056)
- FR-004 spec: [2026-05-22-fr-004-cross-language-prompt-construction-design.md](../superpowers/specs/2026-05-22-fr-004-cross-language-prompt-construction-design.md)
