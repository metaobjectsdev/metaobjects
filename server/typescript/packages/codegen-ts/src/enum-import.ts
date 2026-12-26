// FR-019 / ADR-0026 — import-specifier resolution for shared + provided enums
// and externally-provided value objects (`object.value @provided: true`).
//
// A consuming file references a shared enum `E` by importing it:
//   • materialized (non-@provided) → from the generated shared enums module
//     (`./enums`, at the entity-module target root, package-layout-aware).
//   • @provided                    → from the per-port-configured module
//     (`ctx.providedEnumModule`, either a bare string or a per-package map).
//     Missing config ⇒ a codegen-time error naming the type, its package, and
//     the config key (ADR-0026: namespace is config, not metadata).
//
// A `@provided: true` `object.value` uses the same `ctx.providedEnumModule`
// resolution: no file or type is emitted for it, and every consuming file
// imports its type from the configured module while model validation still runs.

import { posix } from "node:path";
import {
  isMetaObject,
  OBJECT_ATTR_PROVIDED,
  OBJECT_SUBTYPE_VALUE,
  type MetaData,
} from "@metaobjectsdev/metadata";
import { effectivePackage } from "./docs-paths.js";
import { withExtIfRelative, type ExtStyle, type RenderContext } from "./render-context.js";
import { relativeModuleSpecifier } from "./import-path.js";
import { SHARED_ENUMS_BASENAME } from "./templates/enums-file.js";

/**
 * True when `node` is an `object.value` explicitly marked `@provided: true` on
 * its own declaration.
 *
 * ADR-0039 sanctioned own: `@provided` is a declaration-layer provenance marker
 * (like `abstract`) — it never flows down an `extends` chain. A concrete
 * `DiscountedMoney extends Money` where `Money` is `@provided: true` is NOT
 * provided and is materialized under its own name.
 */
export function isProvidedValueObject(node: MetaData | undefined): boolean {
  return (
    node !== undefined &&
    isMetaObject(node) &&
    node.subType === OBJECT_SUBTYPE_VALUE &&
    node.ownAttrs().get(OBJECT_ATTR_PROVIDED) === true
  );
}

/**
 * Specifier to import a MATERIALIZED shared enum into an entity file in
 * `entityPkg`. The shared module sits at the entity-module target root; in
 * package layout the entity may be nested, so the `./enums` base is adjusted by
 * package depth.
 */
export function sharedEnumImportSpecifier(
  ctx: RenderContext,
  entityPkg: string | undefined,
): string {
  // relativeModuleSpecifier adjusts `./enums` for the entity's package depth AND
  // applies the extension style (`.js` under nodenext), so pass the bare base.
  return relativeModuleSpecifier(ctx.selfTarget.outputLayout, entityPkg, `./${SHARED_ENUMS_BASENAME}`, ctx.extStyle);
}

/** Look up the configured external module specifier for a `@provided` type declared in `declaringPkg`. */
function lookupProvidedModule(
  ctx: RenderContext,
  kind: "enum" | "value object",
  typeName: string,
  declaringPkg: string | undefined,
): string {
  const cfg = ctx.providedEnumModule;
  const pkgLabel = declaringPkg !== undefined && declaringPkg !== "" ? `package "${declaringPkg}"` : "the root package";
  const pkgKey = declaringPkg ?? "";
  if (cfg === undefined || (typeof cfg === "string" && cfg === "")) {
    const example = pkgKey !== ""
      ? `providedEnumModule: { "${pkgKey}": "@your-app/types" }`
      : `providedEnumModule: "@your-app/types"`;
    throw new Error(
      `provided ${kind} "${typeName}" (${pkgLabel}) is marked @provided but no module is configured ` +
      `to import it from. Set "providedEnumModule" in your codegen config (e.g. ` +
      `${example}) so the generated code can reference "${typeName}".`,
    );
  }
  if (typeof cfg === "string") {
    return cfg;
  }
  const mapped = Object.hasOwn(cfg, pkgKey) ? cfg[pkgKey] : undefined;
  if (typeof mapped !== "string" || mapped === "") {
    throw new Error(
      `provided ${kind} "${typeName}" (${pkgLabel}) is marked @provided but "providedEnumModule" ` +
      `has no entry for package "${pkgKey}". Add "${pkgKey}": "@your-app/types" to "providedEnumModule" ` +
      `in your codegen config so the generated code can reference "${typeName}".`,
    );
  }
  return mapped;
}

/** Adjust a configured specifier for a file at `fromPath` (relative to outDir root). Non-relative
 *  package/alias specifiers are returned unchanged. */
function adjustSpecifierForPath(spec: string, fromPath: string, extStyle: ExtStyle): string {
  const isRelative = spec.startsWith("./") || spec.startsWith("../");
  if (!isRelative) return spec;
  const dir = posix.dirname(fromPath);
  const depth = dir === "." || dir === "" ? 0 : dir.split("/").length;
  const adjusted = depth > 0
    ? `${"../".repeat(depth)}${spec.startsWith("./") ? spec.slice(2) : spec}`
    : spec;
  return withExtIfRelative(adjusted, extStyle);
}

/**
 * Specifier to import an externally-PROVIDED enum. Resolved from codegen config
 * (`providedEnumModule`); throws a clear codegen-time error when unset or when
 * the map has no entry for `enumPkg`.
 */
export function providedEnumImportSpecifier(
  ctx: RenderContext,
  enumName: string,
  enumPkg?: string,
  fromPkg?: string,
): string {
  const spec = lookupProvidedModule(ctx, "enum", enumName, enumPkg);
  return relativeModuleSpecifier(ctx.selfTarget.outputLayout, fromPkg, spec, ctx.extStyle);
}

/**
 * Specifier to import an externally-PROVIDED `object.value` into a file in
 * `fromPkg` (using the target's outputLayout). Resolved from `providedEnumModule`;
 * throws a clear codegen-time error naming the value object and its declaring package
 * when unset or unmapped.
 */
export function providedValueObjectImportSpecifier(
  ctx: RenderContext,
  vo: MetaData,
  fromPkg?: string,
): string {
  const spec = lookupProvidedModule(ctx, "value object", vo.name, effectivePackage(vo));
  return relativeModuleSpecifier(ctx.selfTarget.outputLayout, fromPkg, spec, ctx.extStyle);
}

/**
 * Specifier to import an externally-PROVIDED `object.value` into a file emitted at
 * `fromPath` (relative to outDir root, e.g. `prompts/Summarize.render.ts` or
 * `acme/shop/operations.contract.ts`).
 */
export function providedValueObjectImportSpecifierFromPath(
  ctx: RenderContext,
  vo: MetaData,
  fromPath: string,
  extStyle: ExtStyle = ctx.extStyle,
): string {
  const spec = lookupProvidedModule(ctx, "value object", vo.name, effectivePackage(vo));
  return adjustSpecifierForPath(spec, fromPath, extStyle);
}
