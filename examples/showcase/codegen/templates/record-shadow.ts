// record-shadow.ts — the emitted spelling of a string-keyed map type in a module
// that also names a local `Record`.
//
// An entity called `Record` gives every generated module that declares or imports
// its type a LOCAL type named `Record`, and a local of that name shadows
// TypeScript's built-in `Record<K, V>` utility for the whole file: `Record<string,
// unknown>` then resolves to the entity type and `tsc` says TS2315 ("Type 'Record'
// is not generic"). The index signature is the very same type without the
// collision, so a module whose object is named `Record` emits it, and every other
// module keeps the built-in spelling byte for byte. (`writeDbType` in
// dialect-module.ts applies the same rule to the `Db` alias.)

/** True when a module for an object of this name carries a local type that shadows the built-in `Record`. */
export function recordNameShadowed(objectName: string): boolean {
  return objectName === "Record";
}

/** `Record<keyTs, valueTs>` — or the identical index signature / mapped type when `recordShadowed`. */
export function mapTypeExpression(valueTs: string, recordShadowed: boolean, keyTs = "string"): string {
  if (!recordShadowed) return `Record<${keyTs}, ${valueTs}>`;
  return keyTs === "string" ? `{ [key: string]: ${valueTs} }` : `{ [K in ${keyTs}]: ${valueTs} }`;
}