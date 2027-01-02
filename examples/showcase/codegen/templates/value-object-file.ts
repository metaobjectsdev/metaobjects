// Value-object file composer — emits a streamlined "value-only" module for
// metaobjects with no writable source.rdb child. Output is the TS interface +
// the Zod schema (and enum type aliases when applicable); no Drizzle table, no
// Infer*Model aliases, no filter allowlists. An `object.value` also gets a
// field-rules constant (`<VO>.<field>.rules`), without `$table` or `$path`.
//
// Two objects land here that are more than a value: a TPH subtype (it shares the
// base's table) and a SOURCELESS ENTITY (identity, no source: a record in a store
// MetaObjects does not manage — see isSourcelessEntity). Both get the create + PATCH
// schemas and the filter/sort allowlists on top of the interface.
//
// Dispatch: entity-file.ts routes here when hasWritableRdbSource(entity) is
// false. The entity may still have read-only source.* children (those are
// handled by the projection path before this one is reached).

import type { MetaObject } from "@metaobjectsdev/metadata";
import { OBJECT_SUBTYPE_VALUE } from "@metaobjectsdev/metadata";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { writeValueObjectInterface, writeEnumTypeAliases } from "./inferred-types.js";
import {
  writeInsertSchemaOnly,
  writeZodValidators,
  writeTphSubtypeReadSchema,
} from "./zod-validators.js";
import { isTphSubtype, tphDiscriminatorPin } from "@metaobjectsdev/codegen-ts/engine";
import { writeEntityConstants, writeValueObjectConstants } from "./entity-constants.js";
import { writeFilterAllowlist, writeSortAllowlist } from "./filter-allowlist.js";
import { writeFilterType } from "./filter-type.js";
import { writeJsonNames } from "@metaobjectsdev/codegen-ts/engine";
import { GENERATED_HEADER, GENERATED_EDIT_NOTE, sidecarComment } from "@metaobjectsdev/codegen-ts/engine";
import { namesRef, namesConstArg } from "@metaobjectsdev/codegen-ts/engine";
import { hasWritableRdbSource, isSourcelessEntity } from "@metaobjectsdev/codegen-ts/engine";
import { isAbstract } from "@metaobjectsdev/codegen-ts/engine";
import { TsWriter } from "@metaobjectsdev/codegen-ts/engine";

/** `_apiPrefix` is unused: no section of a value-only module names a route. Kept for the signature. */
export function renderValueObjectFile(
  obj: MetaObject,
  _apiPrefix = "",
  ctx?: RenderContext,
  opts?: { readonly allowlists?: boolean },
): string {
  const w = new TsWriter();
  writeValueObjectFile(w, obj, ctx, opts);
  return w.toString();
}

/** Write {@link renderValueObjectFile}'s module, header included, into `w`. */
export function writeValueObjectFile(
  w: TsWriter,
  obj: MetaObject,
  ctx?: RenderContext,
  opts?: { readonly allowlists?: boolean },
): void {
  // ADR-0044/#228 — the hand-edit sidecar name follows this value object's EMITTED
  // module name (== the generated filename), so the `.extra.ts` hint is correct
  // even for a collision-qualified value object. Byte-identical (bare) otherwise.
  const emittedName = ctx ? ctx.valueObjectEmittedName(obj) : obj.name;
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${obj.name} (${obj.fqn()})`,
    sidecarComment(`${emittedName}.extra.ts`),
  );
  const tphSubtype = isTphSubtype(obj);
  // A sourceless entity's wire contract: create + PATCH schemas, allowlists, filter type.
  // No constants object — it names a table and a route this object does not have. The
  // allowlists import runtime types, so a contract-only target (runtime: false) skips them.
  const sourceless = !tphSubtype && isSourcelessEntity(obj);

  writeValueObjectInterface(w, obj, ctx);
  writeEnumTypeAliases(w, obj, ctx);
  // FR-017 Tier 2: a TPH subtype lands here (it inherits the base's source.rdb
  // but declares none of its own). In addition to the insert schema it emits a
  // full read schema `<Sub>Schema` so parse<Base>(row) can dispatch to it.
  if (tphSubtype) writeTphSubtypeReadSchema(w.blank(), obj, ctx);
  // FR-036 Program B: a TPH subtype needs BOTH schemas — its per-subtype PATCH
  // route must carry the FR-035 present-key tristate (a non-@required subtype
  // column accepts an explicit null → clears), which lives in the UpdateSchema
  // (.nullable() for non-required). renderZodValidators emits <Sub>InsertSchema +
  // <Sub>UpdateSchema (the update omits the pinned discriminator). A pure value
  // object stays insert-only (no PATCH semantics — an UpdateSchema would mislead).
  if (tphSubtype || sourceless) writeZodValidators(w.blank(), obj, ctx);
  else writeInsertSchemaOnly(w.blank(), obj, ctx);
  if (tphSubtype) {
    // FR-017 Tier 3: a TPH subtype also emits its field-metadata constants object
    // (the `<Sub>` const), so the React form generator can render per-field
    // labels / rules / inputs the same way it does for ordinary entities.
    //
    // §A6/§B2 — a TPH subtype declares no source.rdb of its own; it INHERITS the
    // discriminator base's single shared table (`children()` is resolving — ADR-0039).
    // `resolveObjectNames` therefore returns a DEFINED result for it (`name` is the
    // BASE's physical table name, `fields` covers both the base's inherited columns and
    // the subtype's own), and `namesFile()` really does emit a `<Sub>.names.ts` for it.
    // Same `namesRef` pair every other §A6 site builds; `ctx` is present at every real
    // call site even though the parameter stays optional for a bare unit-test call.
    writeEntityConstants(w, obj, namesConstArg(ctx !== undefined ? namesRef(obj, ctx) : undefined));
  }
  // An `object.value` gets a field-rules constant, so a caller reads `<VO>.<field>.rules`
  // rather than the Zod schema's getters. It has no table or route, so the constant carries
  // no `$table`/`$path`. Only the value subtype: an abstract object, a TPH subtype, a
  // sourceless entity and an entity emitted to a contract-only target also land in this
  // composer, and none of them takes it.
  if (obj.subType === OBJECT_SUBTYPE_VALUE && !isAbstract(obj)) {
    writeValueObjectConstants(w, obj, ctx ? ctx.valueObjectEmittedName(obj) : undefined);
  }
  if (tphSubtype || sourceless) {
    // FR-017 Tier 3: per-subtype filter + sort allowlists, excluding the
    // discriminator (it's pinned by the per-subtype route path, so a client must
    // not filter on it). Included fields are the subtype's own + inherited base
    // filterable fields. Drives the per-subtype REST routes' filter layer. The
    // per-subtype CLIENT filter type is discriminator-excluded too, in lockstep with
    // the allowlist, so a typed `<Sub>Filter` can't express a filter the server would 400.
    // A sourceless entity gets the same allowlists and filter type with no excluded field.
    // Both allowlists import runtime-ts types, so a contract-only target (runtime: false)
    // or `allowlists: false` skips them while keeping the pure client `<Name>Filter` type.
    const discField = tphSubtype ? tphDiscriminatorPin(obj)?.fieldName : undefined;
    if (ctx?.selfTarget.runtime !== false && opts?.allowlists !== false) {
      writeFilterAllowlist(w, obj, discField, ctx);
      writeSortAllowlist(w, obj, discField, ctx);
    }
    writeFilterType(w, obj, discField, ctx?.loadedRoot);
  }
  // A table-backed entity on a contract-only target (runtime: false) renders as its
  // plain shape here, yet the client-side `<Entity>Filter` is a pure type with no
  // server dependency, and consumers need it whatever the target is: the entity-file
  // composer documents it as always emitted (entity-file.ts), and the tanstack grid
  // hook imports it unconditionally — without it a generated hook is a TS2305.
  // Write it exactly as the runtime target's table module does (entity-file.ts's
  // writeFilter: same emitter, same arguments), so the two targets cannot drift.
  // Abstract objects, value objects (no writable source) and TPH subtypes (whose own
  // branch above already wrote theirs) are excluded: their output is byte-identical,
  // and the filter is never written twice.
  if (ctx?.selfTarget.runtime === false && !isAbstract(obj) && !tphSubtype && hasWritableRdbSource(obj)) {
    writeFilterType(w, obj, undefined, ctx.loadedRoot);
  }
  writeJsonNames(w, obj, ctx);
}
