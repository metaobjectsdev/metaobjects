// ADR-0079 — THE single TypeScript/Web accessor for `@jsonName`.
// Browser-safe (imports only `field-constants.ts`, no Node dependencies) so
// `metadata`, `codegen-ts`, `runtime-ts`, `cli`, and `client/web/*` all share
// the exact same rule without duplicating `attr(FIELD_ATTR_JSON_NAME)` reads.

import { FIELD_ATTR_JSON_NAME } from "./field-constants.js";

/** Structural surface shared by `MetaField`, `MetaData`, and browser `MetaFieldRead`. */
export interface FieldJsonNameSource {
  readonly name: string;
  attr(name: string): unknown;
}

/** Explicit `@jsonName` override (resolving via `extends`, ADR-0039), or undefined when absent/blank. */
export function explicitJsonNameOf(field: FieldJsonNameSource): string | undefined {
  const raw = field.attr(FIELD_ATTR_JSON_NAME);
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

/** Effective JSON property name (`@jsonName` when set or inherited, else `field.name`). */
export function effectiveJsonNameOf(field: FieldJsonNameSource): string {
  return explicitJsonNameOf(field) ?? field.name;
}
