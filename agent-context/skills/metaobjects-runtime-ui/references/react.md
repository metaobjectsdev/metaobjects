# React web client

`@metaobjectsdev/react` is the browser-side React runtime. It is **universal** — it
consumes any backend (TS / Java / Kotlin / C# / Python) that speaks the cross-port
REST contract, not just a TS server. It pairs with the `codegen-ts-react`
`formFile()` generator, which emits `<Entity>.form.tsx` files that import from this
package.

## Contents
- Install
- Key exports
- Generated forms (`formFile()`) — with every part, and pages with no form
- Currency input
- Talking to the backend

## Install

```bash
npm install @metaobjectsdev/react @metaobjectsdev/runtime-web
npm install --save-dev @metaobjectsdev/codegen-ts-react
```

`@metaobjectsdev/react` peer-deps on `react`, `react-hook-form`,
`@hookform/resolvers`, and `zod`.

## Key exports

| Export | Purpose |
|---|---|
| `useEntityForm(Entity, InsertSchema)` | React Hook Form bound to a generated Zod insert schema; returns the full `UseFormReturn<T>` plus a `.input.<field>` accessor |
| `<CurrencyInput>` | controlled bidirectional money input — strips symbol/grouping on focus, re-formats on blur, emits integer minor units (cents) to `onChange` |

## Generated forms (`formFile()`)

Wire `formFile()` in `metaobjects.config.ts` and `meta gen` emits a
`<Entity>.form.tsx` per entity. The form spreads `.input.<field>` onto each
control; every metadata-derived attribute (placeholder, type, aria-label, RHF
validation rule) rides along automatically:

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
// Run as shipped, imported from the package (`meta init` wires none). `meta eject <name>`
// copies one into ./codegen/generators/ only when you need to change what it emits.
import { entityFile, queriesFile, barrel } from "@metaobjectsdev/codegen-ts/generators";
import { formFile } from "@metaobjectsdev/codegen-ts-react";

export default defineConfig({
  outDir: "src/generated",
  apiPrefix: "/api",
  generators: [entityFile(), queriesFile(), barrel(), formFile()],
});
```

```tsx
// generated/Author.form.tsx (consumer's view)
import { useEntityForm } from "@metaobjectsdev/react";
import { Author, AuthorInsertSchema } from "./Author";

export function AuthorForm({ onSubmit }: { onSubmit: (v: AuthorInsert) => void }) {
  const form = useEntityForm(Author, AuthorInsertSchema);
  return (
    <form onSubmit={form.handleSubmit(onSubmit)}>
      <input {...form.input.name} />
      <textarea {...form.input.bio} />
      <button type="submit">Save</button>
    </form>
  );
}
```

Validation runs through `zodResolver` against the generated `AuthorInsertSchema`.
`handleSubmit`, `formState`, `setValue`, etc. are all available since the hook
returns the full RHF surface.

### Do not hand-write a form to get its parts

Before writing a form by hand, turn on the generated one's parts. A guided form has plain messages,
a problem list with a link to each field, Cancel, an answer when nothing has changed, an edit that sends
only what changed, test ids and an optional mark, drawn with the app's component map:

```ts
formFile({ componentMap: "./ui/component-map", guided: true,
  inputs: (o) => o.name.endsWith("Input") })   // inputs of operations the app names itself
```

```tsx
<OrderForm mode="update" id={id} testId="orders.form" optionalMark onCancel={goBack} onDone={goBack} />
<CloseOrderInputForm onSubmit={(values) => closeOrder(id, values)} onCancel={goBack} />
```

- App-wide: `defineScreens({ form: { guided, testId, optionalMark }, words })`. Replace a sentence
  with a word such as `form.problem.required` or `Order.code.problem.tooLong`.
- An app's own `Button` must put its `testId` prop on the element.
- For a layout of your own, spread `control(name)` on the input and `fieldProps(name, required)` on
  the `Field`; both come from `use<Entity>Form()`.

### Pages with no form

Import from `@metaobjectsdev/react/record` in a page that only shows records, and load its form on
demand. Set `splitFormLibrary: true` in `metaobjects.config.ts` so generated files do the same. Bun
needs this to keep `react-hook-form` out of the first load; Vite leaves it out by itself.

## Currency input

`field.currency` stores + transmits integer minor units; the browser formats.
`<CurrencyInput>` keeps editing native (cents in, cents out); `formatCurrency`
(from `@metaobjectsdev/runtime-web`) is the display side.

```tsx
import { formatCurrency } from "@metaobjectsdev/runtime-web";
import { CurrencyInput } from "@metaobjectsdev/react";

formatCurrency(1599, "USD", "en-US");   // "$15.99"
<CurrencyInput value={1599} onChange={setCents} currency="USD" locale="en-US" />
```

## Talking to the backend

React forms submit through whatever data layer you wire. For list/query + mutation
hooks against the REST contract, add the TanStack client
(`@metaobjectsdev/tanstack` + `codegen-ts-tanstack`), whose reference `tanstack.md`
installs with that client. Both sit on the single `EntityFetcher` seam your app supplies
at its root (the skill's "The web client: one fetcher, one base URL").
