- **codegen-ts: the shared enums module exports its members without zod.** `enums.ts` now emits
  `export const <E>Values = [...] as const;` beside each shared enum and builds `<E>Enum` from it,
  marked `/* @__PURE__ */`. A browser bundle that imports only `<E>Values` carries no zod.
  `<E>Enum` and the union type are unchanged. Regenerate to pick it up; an ejected `enums-file.ts`
  keeps its own output.
