<!-- @generated — DO NOT EDIT.
     Metamodel reference for the `view` type family — each subtype's composed attributes, allowed children, and cardinality.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# Metamodel — `view` types

Each section below is one `view.<subType>`. The **Attributes** table lists
the subtype's own + concern-contributed attributes (provider-tagged); universal
documentation attributes are omitted here (see [providers.md](../providers.md)).
**Allowed children** lists the structural child rules with their cardinality
(`min..max`, `*` = unbounded).

### view.base

Abstract view base — the shared root subtype for field-level UI/render hints. A view declares how a field's value is rendered or edited; the base carries no attrs of its own. Not authored directly: a `view.base` node fails to load (ERR_ABSTRACT_SUBTYPE_AUTHORED) — this subtype is a registry anchor concrete subtypes inherit from, never a node in a document.

**Owning provider:** metaobjects-core-types

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.checkbox

Checkbox selection control.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.currency

Currency display formatting (locale-aware via @locale).

**Owning provider:** metaobjects-core-types

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@locale` | string | no | `en-US` |  | metaobjects-ui | BCP 47 locale code controlling currency display formatting. Defaults to 'en-US' when omitted. |

**Allowed children**

- `validator.*` — 0..*

### view.date

Date picker / date display.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.dropdown

Single-select dropdown control.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.hidden

Not rendered; carried but not shown.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.hotlink

Renders the value as a clickable link.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@opens` | string | no |  |  | metaobjects-screens | The place this link opens, by meaning (a written place name, a derived place `<Object>.<group>`, or the short form `<group>` for a place of the owning object). Absent, derived from what the field is: key opens this record, reference or passthrough opens that record, anything else is an external address. |

**Allowed children**

- `validator.*` — 0..*

### view.image

Image upload/display control; the field stores an opaque storage key (field.string).

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@accept` | string[] | no |  |  | metaobjects-ui-web | Accepted MIME types (client guard; the server re-enforces). |
| `@aspectRatio` | double | no |  |  | metaobjects-ui-web | Crop aspect ratio (width / height). Omit for freeform. |
| `@maxBytes` | int | no |  |  | metaobjects-ui-web | Client-side size ceiling in bytes. |
| `@maxEdge` | int | no |  |  | metaobjects-ui-web | Longest-edge bound in px for the re-encoded output. |
| `@store` | string | no |  |  | metaobjects-ui-web | Opaque storage-namespace hint passed to the upload adapter (not infrastructure). |

**Allowed children**

- `validator.*` — 0..*

### view.month

Month picker / month display.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.number

Numeric input control.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.password

Masked input for sensitive values.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.radio

Radio-button selection control.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.text

Single-line text input/display.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

### view.textarea

Multi-line text area.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

| Attribute | Type | Required | Default | Allowed values | Provider | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `@rows` | int | no |  |  | metaobjects-ui-web | Visible row count for the generated <textarea>; the form generator defaults to 4 when absent. |

**Allowed children**

- `validator.*` — 0..*

### view.web

Abstract base for web-rendered views.

**Owning provider:** metaobjects-core-types

**Language-specific to:** typescript — every port loads and type-checks it; no other port acts on it, and it is not pending there.

**Attributes**

_No subtype-specific attributes._

**Allowed children**

- `validator.*` — 0..*

