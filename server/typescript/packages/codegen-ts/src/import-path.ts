// Package-driven output placement — path + import-specifier computation.
// In "flat" mode every function returns exactly today's value, so flat
// output is byte-identical. See
// docs/superpowers/specs/2026-05-18-phase4d-package-output-placement-design.md.

import { relative as posixRelative } from "node:path/posix";
import { PACKAGE_SEPARATOR, type MetaData } from "@metaobjectsdev/metadata";
import { CodegenError } from "./errors.js";
import { isProvidedValueObject, providedValueObjectImportSpecifier } from "./enum-import.js";
import { importName, importType, type TsImport } from "./writer/ts-fragment.js";
import { withExt, withExtIfRelative, type ExtStyle, type RenderContext } from "./render-context.js";

export type OutputLayout = "flat" | "package";

/** The layout a target writes in when none is declared: `"flat"`, one directory. Declare
 *  `outputLayout: "package"` for a directory per metadata package. (Main's shipped default; the
 *  rc.19 R63 flip to `"package"` was not carried through the merge.) */
export const DEFAULT_OUTPUT_LAYOUT: OutputLayout = "flat";

/** "a::b::c" → "a/b/c"; undefined / "" → "". */
export function packageToPath(pkg: string | undefined): string {
  if (pkg === undefined || pkg === "") return "";
  return pkg.split(PACKAGE_SEPARATOR).join("/");
}

/** Output path (relative to outDir) for an entity's generated file. */
export function entityOutputPath(
  layout: OutputLayout,
  pkg: string | undefined,
  filename: string,
): string {
  if (layout === "flat") return filename;
  const dir = packageToPath(pkg);
  return dir === "" ? filename : `${dir}/${filename}`;
}

/** Relative dir prefix (ending in "/") from `fromDir` to `toDir`, both
 *  POSIX paths relative to outDir. Same dir → "./". */
function relativeDirPrefix(fromDir: string, toDir: string): string {
  let rel = posixRelative(fromDir, toDir);
  if (rel === "") rel = ".";
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return `${rel}/`;
}

/** Module specifier to import `toEntity` (in `toPkg`) from a file in `fromPkg`.
 *  Flat → always "./<toEntity>". */
export function crossEntitySpecifier(
  layout: OutputLayout,
  fromPkg: string | undefined,
  toPkg: string | undefined,
  toEntity: string,
  extStyle: ExtStyle,
): string {
  if (layout === "flat") return withExt(`./${toEntity}`, extStyle);
  const prefix = relativeDirPrefix(packageToPath(fromPkg), packageToPath(toPkg));
  return withExt(`${prefix}${toEntity}`, extStyle);
}

/**
 * Module specifier to import value object `vo`'s module (`<VO>.ts`) from a file that lives in
 * `fromPkg`. Value objects are emitted by the entity-file generator into the SAME target as
 * entities, so this is the same same-target, package- + extStyle-aware resolution that FK
 * references use.
 *
 * This is the SINGLE source of truth shared by the places that reference a VO — the field's TS
 * type (inferred-types), its runtime Zod schema (zod-validators), and its Drizzle `.$type<>()`
 * (drizzle-schema). They MUST resolve a given VO to the identical module or they would import two
 * distinct symbols; routing all of them through this function makes divergence impossible.
 *
 * Keyed by the NODE the field's `@objectRef` names, never its short name: two same-named value
 * objects in two packages are two modules. An unresolved reference (`vo`
 * undefined) falls back to `voName` in `fromPkg`, a same-dir `./<VO>` specifier.
 */
export function valueObjectModuleSpecifier(
  vo: MetaData | undefined,
  voName: string,
  fromPkg: string | undefined,
  layout: OutputLayout,
  extStyle: ExtStyle,
): string {
  if (vo === undefined) return crossEntitySpecifier(layout, fromPkg, fromPkg, voName, extStyle);
  // The pre-1.3 shape was `(voName, ctx.packageOf, fromPkg, layout, extStyle)`. An owned template
  // copied from 1.2 still passes it, and both shapes take five arguments, so nothing refuses the
  // call before it runs: without this check the first symptom is a bare
  // "node.resolutionKey is not a function" from deep inside the module walk.
  if (!isNode(vo)) {
    throw new CodegenError(
      `valueObjectModuleSpecifier: the first argument must be the value object's node, got ${describeArg(vo)}. ` +
        "Since 1.3.0 the signature is valueObjectModuleSpecifier(vo, voName, fromPkg, layout, extStyle); " +
        "a template written for 1.2 that calls valueObjectModuleSpecifier(name, ctx.packageOf, fromPkg, layout, extStyle) " +
        "passes ctx.resolveValueObject(field) first and the name second, or is refreshed with `meta eject <generator>`.",
    );
  }
  return crossEntitySpecifier(layout, fromPkg, nodePackage(vo), vo.name, extStyle);
}

/** True when `value` can be read as a metadata node here: it has a callable `resolutionKey`. */
function isNode(value: unknown): value is MetaData {
  return typeof value === "object" && value !== null &&
    typeof (value as { resolutionKey?: unknown }).resolutionKey === "function";
}

/** A short description of a wrong argument for the error above: a string is quoted, anything
 *  else is named by its type. */
function describeArg(value: unknown): string {
  if (typeof value === "string") return `the string "${value}"`;
  if (value === null) return "null";
  return `${typeof value === "object" ? "an object" : `a ${typeof value}`} with no resolutionKey()`;
}

/**
 * The import symbol of `<VO><suffix>` (the interface with `suffix` "", the Zod schema with
 * "InsertSchema") for the value object `field`'s `@objectRef` names, from a file in `fromPkg`.
 * Bound under the render context's local name: the value object's own name, or its
 * package-qualified alias when another object shares the short name
 * (`import type { Note as AcmeAlphaNote }`), so two same-named value objects can meet in one
 * file without either type being renamed.
 */
export function valueObjectFieldImport(
  ctx: RenderContext,
  field: MetaData,
  fromPkg: string | undefined,
  suffix: string,
  typeOnly: boolean,
): TsImport {
  const vo = ctx.resolveValueObject(field);
  const local = ctx.resolveValueObjectName(field);
  const exported = vo?.name ?? local;
  const spec = isProvidedValueObject(vo)
    ? providedValueObjectImportSpecifier(ctx, vo!, fromPkg)
    : valueObjectModuleSpecifier(vo, local, fromPkg, ctx.outputLayout, ctx.extStyle);
  return (typeOnly ? importType : importName)(`${exported}${suffix}`, spec, `${local}${suffix}`);
}

/** A node's effective package (its resolution key minus the short name), as `docs-paths.ts`
 *  `effectivePackage` reads it; undefined at the root. */
function nodePackage(node: MetaData): string | undefined {
  const key = node.resolutionKey();
  const suffix = `${PACKAGE_SEPARATOR}${node.name}`;
  return key.endsWith(suffix) ? key.slice(0, -suffix.length) : undefined;
}

/** Barrel (at outDir root) re-export specifier for an entity.
 *  Equivalent to crossEntitySpecifier with fromPkg=undefined (barrel is always at root). */
export function barrelEntrySpecifier(
  layout: OutputLayout,
  pkg: string | undefined,
  entity: string,
  extStyle: ExtStyle,
): string {
  return crossEntitySpecifier(layout, undefined, pkg, entity, extStyle);
}

/** A `dbImport` (or any module specifier) adjusted for a file at the given
 *  package depth AND the extension style. A non-relative specifier (alias /
 *  package) is depth- and extension-invariant and returned unchanged; a relative
 *  one gets extra "../" per package segment and, under extStyle "js", a `.js`
 *  extension (so `../db` → `../db.js`, required by nodenext). Caller contract: a
 *  relative moduleSpec must be relative to outDir root (as dbImport is). */
export function relativeModuleSpecifier(
  layout: OutputLayout,
  pkg: string | undefined,
  moduleSpec: string,
  extStyle: ExtStyle,
): string {
  const isRelative = moduleSpec.startsWith("./") || moduleSpec.startsWith("../");
  if (!isRelative) return moduleSpec;
  let spec = moduleSpec;
  if (layout !== "flat") {
    const dir = packageToPath(pkg);
    const depth = dir === "" ? 0 : dir.split("/").length;
    if (depth > 0) {
      const extra = "../".repeat(depth);
      spec = moduleSpec.startsWith("./") ? extra + moduleSpec.slice(2) : extra + moduleSpec;
    }
  }
  return withExtIfRelative(spec, extStyle);
}

/** A fully-resolved output destination. Import-identity belongs to the
 *  destination, not the generator. */
export interface ResolvedTarget {
  name: string;
  outDir: string;
  /** Package-specifier prefix others use to import modules produced here.
   *  Required only when another target imports from this one. */
  importBase: string | undefined;
  outputLayout: OutputLayout;
  dbImport: string;
  /**
   * Whether this target emits server runtime bindings. `true` (the default for
   * the implicit "default" target) = a full server package: Drizzle tables/views,
   * `runtime-ts` filter/sort allowlists, the whole DB layer. `false` = a
   * contract-only target: Zod schemas + inferred TS types ONLY, with no
   * `drizzle-orm` / `runtime-ts` import — for a shared wire-contract package
   * consumed by a UI/web client that has no database. The axis is the target's
   * AUDIENCE (server vs client), not any one artifact: in a contract target an
   * entity drops its `pgTable`, a projection drops its `pgView`, every object
   * renders as its plain shape. Allowlists are off here too (contract ⇒ no
   * `runtime-ts`); the finer `allowlists` knob only applies within a runtime target.
   */
  runtime: boolean;
}

/** importBase + (package path when package layout) + entity, extension-less. */
function crossTargetEntityPath(
  entityTarget: ResolvedTarget,
  entityPkg: string | undefined,
  entityName: string,
): string {
  const base = entityTarget.importBase;
  if (base === undefined) {
    throw new Error(
      `Cannot emit cross-target import: target "${entityTarget.name}" has no importBase. ` +
      `Set importBase on the target that holds the entity modules.`,
    );
  }
  const pkgPath = entityTarget.outputLayout === "package" ? packageToPath(entityPkg) : "";
  return pkgPath === "" ? `${base}/${entityName}` : `${base}/${pkgPath}/${entityName}`;
}

/** Specifier to import entity `entityName` (in `entityPkg`, produced into
 *  `entityTarget`) from a file emitted into `selfTarget`. Same target → relative
 *  (extStyle honored); cross target → extension-less importBase path. */
export function entityModuleSpecifier(
  selfTarget: ResolvedTarget,
  entityTarget: ResolvedTarget,
  entityPkg: string | undefined,
  entityName: string,
  extStyle: ExtStyle,
): string {
  if (selfTarget.name === entityTarget.name) {
    return crossEntitySpecifier(entityTarget.outputLayout, entityPkg, entityPkg, entityName, extStyle);
  }
  return crossTargetEntityPath(entityTarget, entityPkg, entityName);
}

/** A same-target sibling module (e.g. "<Entity>.columns"). Always relative,
 *  package-layout aware, extStyle honored. */
export function siblingSpecifier(
  selfTarget: ResolvedTarget,
  entityPkg: string | undefined,
  basename: string,
  extStyle: ExtStyle,
): string {
  return crossEntitySpecifier(selfTarget.outputLayout, entityPkg, entityPkg, basename, extStyle);
}

/** Barrel re-export specifier. Barrel sits at its target root, so same-target
 *  uses fromPkg=undefined (barrelEntrySpecifier); cross-target is the
 *  extension-less importBase path. */
export function barrelModuleSpecifier(
  selfTarget: ResolvedTarget,
  entityTarget: ResolvedTarget,
  entityPkg: string | undefined,
  entityName: string,
  extStyle: ExtStyle,
): string {
  if (selfTarget.name === entityTarget.name) {
    return barrelEntrySpecifier(entityTarget.outputLayout, entityPkg, entityName, extStyle);
  }
  return crossTargetEntityPath(entityTarget, entityPkg, entityName);
}
