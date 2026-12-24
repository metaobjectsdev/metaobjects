// FR-019 — shared enums module.
//
// Emits, ONCE per run, the materialized (non-@provided) shared enum types that
// at least one concrete entity field references via `extends` of a root-level
// abstract `field.enum`. Each enum yields:
//   • `export type <E> = "A" | "B";`   — the cross-port type identity
//   • `export const <E>Values = ["A", "B"] as const;` — the members, usable without zod
//   • `export const <E>Enum = z.enum(<E>Values);` — the shared Zod validator, marked pure so
//     a bundler drops it (and zod with it) from a bundle that imports only the members
//
// Consuming entity files import these instead of redeclaring the union inline.
// @provided enums are NEVER materialized here (they live in hand-written code,
// imported from the configured providedEnumModule).

import type { MetaRoot } from "@metaobjectsdev/metadata";
import { GENERATED_HEADER, GENERATED_EDIT_NOTE } from "@metaobjectsdev/codegen-ts/engine";
import { materializedSharedEnums, type SharedEnum } from "@metaobjectsdev/codegen-ts/engine";
import { enumUnionString } from "./inferred-types.js";
import { TsWriter } from "@metaobjectsdev/codegen-ts/engine";

/** Basename (no extension) of the shared-enums module emitted at the entity-module target root. */
export const SHARED_ENUMS_BASENAME = "enums";

/** The exported Zod-constant name for a shared enum (`<E>Enum`). */
export function sharedEnumZodConstName(enumName: string): string {
  return `${enumName}Enum`;
}

/** The exported member-list constant of a shared enum (`<E>Values`). */
export function sharedEnumValuesConstName(enumName: string): string {
  return `${enumName}Values`;
}

/** One enum's declarations: the type alias, the member list and the shared z.enum const. */
export function writeOneSharedEnum(w: TsWriter, e: SharedEnum): void {
  const z = w.use("z", "zod");
  const members = e.values.map((v) => JSON.stringify(v)).join(", ");
  w.line(`export type ${e.name} = ${enumUnionString(e.values)};`);
  const valuesConst = sharedEnumValuesConstName(e.name);
  w.line(`export const ${valuesConst} = [${members}] as const;`);
  w.line(`export const ${sharedEnumZodConstName(e.name)} = /* @__PURE__ */ ${z}.enum(${valuesConst});`);
}

/**
 * The full shared-enums module body, or null when the model has no materialized
 * shared enums (so the generator emits no file at all).
 *
 * `opts.select` (FR-023 §11.1 item 2) — the model-wide scope predicate over a
 * CONSUMING entity's `resolutionKey()`: an enum extended only by entities
 * `select` excludes is not materialized. This module renders once per run from
 * the WHOLE loaded root (never per-generator-filtered — see #266), so it is the
 * one shared-enums call site that must be threaded the scope predicate
 * separately from `ctx.matches`. Omitted ⇒ every entity counts, byte-identical
 * to a caller that never passes `opts` at all.
 */
export function renderSharedEnumsFile(
  root: MetaRoot,
  opts?: { select?: (fqn: string) => boolean },
): string | null {
  const enums = materializedSharedEnums(root, opts?.select);
  if (enums.length === 0) return null;

  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    "// Shared enum types (FR-019): one declaration per reused package-level enum.",
  );
  for (const e of enums) {
    w.blank();
    writeOneSharedEnum(w, e);
  }
  return w.toString();
}
