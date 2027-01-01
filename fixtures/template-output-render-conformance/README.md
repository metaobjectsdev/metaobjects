# template.output render-helper conformance corpus

Cross-port oracle for the `template.output` **render-helper** generator
(`render<Name>(payload, provider)`). Every port (TS, Java today; C#, Python,
Kotlin to follow) must generate render helpers from this exact metadata + the
exact `templates/` here and produce the outputs pinned below — byte for byte.

The provider resolves a 2-layer logical reference `group/source` to
`<templates>/group/source.mustache`. So `@textRef="pages/welcome"` resolves to
`templates/pages/welcome.mustache`, `@subjectRef="emails/welcome.subject"`
resolves to `templates/emails/welcome.subject.mustache`, and so on.

## Files

- `meta.json` — the metadata: a payload value-object `Welcome { name: string }`
  plus two `template.output` nodes over it:
  - `WelcomePage` — `@kind=document`, `@format=html`, `@textRef="pages/welcome"`,
    `@payloadRef=Welcome`. Generates `renderWelcomePage(payload, provider): string`.
  - `WelcomeEmail` — `@kind=email`, `@subjectRef="emails/welcome.subject"`,
    `@htmlBodyRef="emails/welcome.html"`, `@textBodyRef="emails/welcome.txt"`,
    `@payloadRef=Welcome`. Generates `renderWelcomeEmail(payload, provider): EmailDocument`.
- `templates/pages/welcome.mustache` = `Hello {{name}}`
- `templates/emails/welcome.subject.mustache` = `Welcome {{name}}`
- `templates/emails/welcome.html.mustache` = `<p>Hi {{name}}</p>`
- `templates/emails/welcome.txt.mustache` = `Hi {{name}}`
- `nested/meta.json` — a **no-package** sub-corpus carrying the nested/array
  email case (`Order` over `Customer` + `Item[]`); see "Nested + array email"
  below. It shares the same `templates/` dir.
- `xpkg-collision/` — a **multi-package** sub-corpus (`meta.alpha.json` +
  `meta.beta.json` + `meta.app.json`) gating **FQN-exact** nested `@objectRef`
  resolution across a cross-package short-name collision (ADR-0041) AND the
  collision-aware payload-record naming contract (ADR-0044); see
  "Cross-package short-name collision" below. It also shares `templates/`.
- `templates/emails/order.subject.mustache` = `Order for {{customer.name}}`
- `templates/emails/order.html.mustache` =
  `<h1>{{customer.name}}</h1><ul>{{#items}}<li>{{sku}} x{{qty}}</li>{{/items}}</ul>{{> shared/footer}}`
- `templates/emails/order.txt.mustache` =
  `Order for {{customer.name}}:{{#items}} {{sku}} x{{qty}};{{/items}}`
- `templates/shared/footer.mustache` = `<hr/>Sent by Acme` (a partial reused by
  the order html body).
- `drift/` — the build-time drift case (see below).

(None of the `.mustache` files carry a trailing newline, so the rendered output
has none either.)

## Expected outputs — payload `{ name: "Ada" }`

| template      | kind     | call                                  | expected result |
| ------------- | -------- | ------------------------------------- | --------------- |
| `WelcomePage`  | document | `renderWelcomePage({name:"Ada"}, p)`   | `"Hello Ada"`   |
| `WelcomeEmail` | email    | `renderWelcomeEmail({name:"Ada"}, p)`  | `EmailDocument` below |

`EmailDocument` for `WelcomeEmail`:

- `subject`  = `"Welcome Ada"`
- `htmlBody` = `"<p>Hi Ada</p>"`
- `textBody` = `"Hi Ada"`

(`name` carries no HTML-special characters, so the `html`-format html body is
identical to its text source after interpolation.)

## Email HTML safety — payload `{ name: "<b>A & Co</b>" }`

Renders the SAME `WelcomeEmail` with a markup/XSS-bearing name, proving the
`@format=html` part escapes while the `@format=text` parts stay raw. The engine
owns escaping (Mustache's own HTML-escaping is disabled); the `html` escaper is
the XML entity set (`<`→`&lt;`, `>`→`&gt;`, `&`→`&amp;`, `"`→`&quot;`, `'`→`&#39;`).

- `subject`  (text) = `"Welcome <b>A & Co</b>"` — RAW
- `htmlBody` (html) = `"<p>Hi &lt;b&gt;A &amp; Co&lt;/b&gt;</p>"` — ESCAPED
  (no raw `<b>` reaches a mail client)
- `textBody` (text) = `"Hi <b>A & Co</b>"` — RAW

## Nested + array email — `nested/meta.json`, `OrderEmail`

`nested/meta.json` is a **no-package** sub-corpus: payload VOs
`Customer { name: string }`, `Item { sku: string, qty: int }`, and
`Order { customer: Customer (field.object @objectRef), items: Item[] (field.object
@objectRef, isArray) }`, plus an `email` template `OrderEmail`
(`@payloadRef=Order`) over the `order.*` part-refs. It has **no package** on
purpose: a bare `@objectRef` resolves identically across ports only when there is
no package: a bare `@objectRef` matches the value-object's short name in every
port, so this sub-corpus isolates the nested/array/partial shape from any
package-resolution concern. (The *packaged*/fully-qualified `@objectRef` case is
gated separately by `xpkg-collision/` below, per ADR-0041.) The shared
`templates/emails/order.*` + `templates/shared/footer` mustaches are reused.

Rendered with `{ customer: { name: "Ada" }, items: [ { sku: "A1", qty: 2 },
{ sku: "B2", qty: 1 } ] }`:

- `subject`  (text) = `"Order for Ada"`
- `htmlBody` (html) =
  `"<h1>Ada</h1><ul><li>A1 x2</li><li>B2 x1</li></ul><hr/>Sent by Acme"`
  (the `{{#items}}` loop expands both items; the `{{> shared/footer}}` partial
  resolves and is appended)
- `textBody` (text) = `"Order for Ada: A1 x2; B2 x1;"`

(No value carries HTML-special characters, so the `html` body is unescaped after
interpolation; the items/customer payload is plain.) The clean nested template
passes the BUILD-TIME drift gate — and a `{{#items}}{{bogus}}{{/items}}`
section-context drift (a `{{bogus}}` not on the `Item` element type the section
pushes) FAILS codegen with `ERR_VAR_NOT_ON_PAYLOAD`, proving the gate walks the
nested/section context, not just the root.

## Cross-package short-name collision — `xpkg-collision/`, `DigestDoc`

A **multi-package** sub-corpus (loaded as three sources — `meta.alpha.json` +
`meta.beta.json` + `meta.app.json`, mirroring
`fixtures/conformance/loader-same-name-distinct-packages`) that gates **FQN-exact**
nested `@objectRef` resolution (ADR-0041):

- `acme::alpha` declares `object.value Note { alphaText: string }`.
- `acme::beta` declares `object.value Note { betaText: string }` — a **colliding
  short name** in a different package.
- `acme::app` declares payload `object.value Digest` with two `field.object`
  children referencing the two Notes by **fully-qualified** `@objectRef`
  (`acme::alpha::Note`, `acme::beta::Note`), and a `document` `template.output`
  `DigestDoc` (`@format=html`, `@textRef="xpkg/digest"`, `@payloadRef="Digest"`).
- `templates/xpkg/digest.mustache` = `Alpha={{fromAlpha.alphaText}} Beta={{fromBeta.betaText}}`

Each port must resolve a fully-qualified `@objectRef` **exactly** on the
package-qualified name — never a bare-tail fallback that binds whichever `Note`
loads first. A bare-tail resolver collapses BOTH refs to one package's `Note`, so
one of `{{fromAlpha.alphaText}}`/`{{fromBeta.betaText}}` lands on the wrong element
type and the build-time drift gate throws `ERR_VAR_NOT_ON_PAYLOAD`. FQN-exact
resolution binds each ref to its own package, so the clean template passes.

Rendered with `{ fromAlpha: { alphaText: "AA" }, fromBeta: { betaText: "BB" } }`:

- `renderDigestDoc(...)` = `"Alpha=AA Beta=BB"`

### Value-object type naming contract (ADR-0044, ADR-0056)

The two colliding VOs share the BARE short name `Note`. Since
[ADR-0056](../../spec/decisions/ADR-0056-value-object-types-are-generated-once.md) a
template declares no payload type of its own: the payload IS the value object's own
type, emitted once by the port's value-object generator (TS `entity`, C# `entity`,
Java `value-object`, Kotlin `entity`, Python `entity`) and referenced by the render
helper. [ADR-0044](../../spec/decisions/ADR-0044-payload-record-naming-cross-package-collision.md)'s
naming rule now applies to those types, and this sub-corpus is the executable oracle
for it, in addition to gating the `@objectRef` **resolver** above:

1. **The types a port's conformance runner uses MUST be GENERATOR-emitted —
   hand-authoring (or any other manual reconciliation) is PROHIBITED.** A
   hand-written merged type (`{ alphaText?; betaText? }`, both optional, both shapes
   folded into one) is exactly the silently-wrong-adjacent shape ADR-0044 rejects:
   it erases `@required` and lets a typo against either real shape type-check.
   Construct the render-time payload instance from the port's REAL generated
   value-object types for this fixture.
2. **Naming rule:** a value object's type lives at the value object's own location, and
   it is never renamed (ADR-0044 Amendment 1, ADR-0056 Amendment 2). Where that location
   is a package the language keeps separate (Java, Kotlin), the package tells the two
   apart. Where the port can write one flat namespace or directory, the two are placed
   apart by configuration: TypeScript and Python by the package output layout (one
   module per package directory), C# by package namespaces (each type in its package's
   namespace, references across namespaces written `global::`-qualified). A file that
   meets both binds them under package-qualified local aliases (TypeScript
   `Note as AcmeAlphaNote`, Python `from ..alpha.Note import Note as AcmeAlphaNote`); the
   types themselves keep the name `Note`. Two objects that would still emit one name
   into one scope (the flat layout, or one C# namespace) are refused with
   `ERR_NAME_COLLISION`, naming both. C# and Python count a clash against every
   top-level object, because an entity shares their namespace or module directory.
3. **Expected emitted names for this fixture, per port** (`Digest` itself does
   not collide and stays bare in every port):

   | Port | `acme::alpha::Note` | `acme::beta::Note` |
   |---|---|---|
   | TypeScript (`interface`, package layout) | `acme/alpha/Note.ts` `Note` | `acme/beta/Note.ts` `Note` |
   | C# (POCO, package layout + package namespaces) | `acme/alpha/Note.g.cs` `Acme.Alpha.Note` | `acme/beta/Note.g.cs` `Acme.Beta.Note` |
   | Java (`record`) | `acme.alpha.Note` | `acme.beta.Note` |
   | Kotlin (data class) | `acme.alpha.Note` | `acme.beta.Note` |
   | Python (Pydantic model, package layout) | `acme/alpha/Note.py` `Note` | `acme/beta/Note.py` `Note` |

The render-output pins above (`"Alpha=AA Beta=BB"`) are UNCHANGED by this contract
— the render engine and the build-time verify field-tree resolve against
**metadata**, never against type names. Type *source* stays per-port idiomatic
(Tier-1 codegen); this sub-corpus gates it by compile + construct + render + name
assertions, strengthening the gate rather than weakening it.

## Cross-package short-name collision with extract/output-parser tier — `xpkg-collision-json/`

Identical to `xpkg-collision/` above (same three metadata files, same `Digest`
payload with colliding `Note` VOs from `acme::alpha` and `acme::beta`), but the
`DigestDoc` `template.output` has `@format="json"` instead of `@format="html"`,
and it additionally declares a `DigestPrompt` `template.prompt` whose
`@responseRef` is that same `Digest` payload.

**The `DigestPrompt` node is what exercises the extract/output-parser tier.**
Since [ADR-0052](../../spec/decisions/ADR-0052-template-direction-outbound-vs-inbound.md)
that tier is INBOUND and keys on a `template.prompt` declaring `@responseRef` —
never on `template.output`, and never on `@format ∈ {json,xml}`, which was the
old gate. `template.output` is outbound only and emits no parser, extractor or
response-format fragment at all, so `DigestDoc` drives the render helper and
nothing else.

The prompt was ADDED beside the output rather than replacing it, deliberately:
this corpus is the outbound render oracle AND the value-object optionality
oracle, so converting `DigestDoc` would have traded two guarantees for a third.
Ports implementing this fixture should expect BOTH nodes, and should emit
inbound artifacts named for `DigestPrompt`, not `DigestDoc`.

The generated render helper, collision-aware value-object naming, and render output
remain identical — see
[Cross-package short-name collision](#cross-package-short-name-collision--xpkg-collision-digestdoc)
above for the full contract and expected names (`Note` in its own package in every
port). The inbound tier's lenient mirrors are keyed by the value object rather than the
template (ADR-0056 rule 3): in TypeScript, declarations of one module named by the value
object's local alias (`AcmeAlphaNoteExtracted`).

## Expected build-time drift FAILURE — `drift/`

`drift/meta.json` declares the same `Welcome` VO and a `document`
`template.output` `WelcomePage` whose `@textRef="pages/bad"` resolves to
`drift/templates/pages/bad.mustache` = `Hi {{missing}}`. `{{missing}}` is **not**
a field on the `Welcome` payload VO.

Generating the render helper for this case MUST **fail codegen** (throw) with the
error code `ERR_VAR_NOT_ON_PAYLOAD`, and the message must name the offending
field (`missing`), the template (`WelcomePage`), and the ref (`pages/bad`). This
is the build-time gate that stops a template from drifting away from its payload
contract.

## Runtime drift — `runtime-drift/`

A variable that is not on the payload must RAISE at render time, never render as empty. The
build-time gate cannot see this case: the helper is generated against clean text, and the text is
edited or served by another provider afterwards. `runtime-drift/meta.json` declares the `Welcome`
payload plus a `template.output` (`WelcomePage`) and a `template.prompt` (`WelcomePrompt`) over the
same ref `pages/welcome`. Each port:

1. generates both helpers with the CLEAN `templates/` (the codegen gate passes);
2. renders with `templates/` → `"Hello Ada"`;
3. renders with `runtime-drift/templates/` (`pages/welcome.mustache` = `Hello {{nmae}}`) → the
   helper throws, and the message contains `ERR_VAR_NOT_ON_PAYLOAD (nmae)`.

The same `meta.json` also declares a `template.output @kind: email` (`WelcomeEmail`) over the
`emails/welcome.*` refs. Each port generates its helper from the clean `templates/`, renders it
clean, then renders it once against each of `runtime-drift/email-subject/`, `email-html/` and
`email-text/`. Each of those directories is a full copy of the three email parts with exactly one
part drifted to `{{nmae}}`, so the subject, the html body and the text body are each shown to
raise `ERR_VAR_NOT_ON_PAYLOAD (nmae)`.

## Float digits — `float-digits/`, `ScorePrompt`

`float-digits/meta.json` declares `object.value Score { value: field.float (@required: true) }`
and a `template.prompt` `ScorePrompt` (`@payloadRef=Score`, `@textRef="prompts/score"`,
`@format="text"`), with `templates/prompts/score.mustache` = `score={{value}}`.

Constructed from the port's REAL generated `Score` type with `0.7` (single-precision `0.7f` /
`0.7_f32` in ports with a 32-bit float type) and rendered through the generated `ScorePrompt`
helper:

- `renderScorePrompt(...)` = `"score=0.7"`

Ports whose native type for `field.float` is 32-bit IEEE 754 (`f32` / `float` / `Float`) must
preserve the float's shortest decimal digits (`0.7`) rather than widening it through 64-bit
binary representation (`0.699999988079071`).
