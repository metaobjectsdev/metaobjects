// The tenant of a generated query function (ADR-0072 §3): the required parameter it takes, the
// condition it adds to every statement, the owner it stamps on an insert, and the check of each
// reference a write sets. The functions hold plain Drizzle and import nothing from MetaObjects.

import { type MetaObject } from "@metaobjectsdev/metadata";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { entityModuleSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";
import { subTypeToTsType } from "@metaobjectsdev/codegen-ts/engine";
import { findByIdFnName, memberAccess } from "@metaobjectsdev/codegen-ts/engine";
import { readsBuiltIns, stampsTenant, tenantModelOf, tenantOfModel, type TenantReferenceModel } from "@metaobjectsdev/codegen-ts/engine";
import type { TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { insertSchemaFields, updateSchemaFields } from "./zod-validators.js";
import { isWriteThrough } from "@metaobjectsdev/codegen-ts/engine";

/** Which rows a statement reaches: a `read` answers a shared-defaults object's built-in rows too. */
export type FinderReach = "read" | "write";

/** What a query function adds for the tenant; every member is empty for an object with none. */
export interface FinderTenant {
  /** `tenantId: number, `, the parameter after `db`. */
  readonly param: string;
  /** `tenantId, `, the same as an argument. */
  readonly arg: string;
  /** {@link param} for an insert, empty on the tenant entity, whose create names no other tenant. */
  readonly insertParam: string;
  /** True when a read reaches rows a write does not (a shared-defaults object's built-in rows). */
  readonly builtIns: boolean;
  /** `cond` and the tenant's condition on `on`, as one expression. */
  and(cond: string, on: string, reach: FinderReach): string;
  /** `.where(<the tenant's condition>)` on `on`, or nothing. */
  where(on: string, reach: FinderReach): string;
  /** The row to insert: `values` with the owner stamped, whatever the caller sent. */
  stamped(values: string): string;
  /** `, <owner>: tenantId`, the member {@link stamped} adds. */
  readonly stamp: string;
  /** The insert's reference checks on `validated`. */
  checkInsert(): void;
  /** The update's, on the row `key` names. `loose` when `validated` is a `Record<string, unknown>`. */
  checkUpdate(key: string, loose?: boolean): void;
}

const NONE: FinderTenant = {
  param: "",
  arg: "",
  insertParam: "",
  builtIns: false,
  and: (cond) => cond,
  where: () => "",
  stamped: (values) => values,
  stamp: "",
  checkInsert: () => {},
  checkUpdate: () => {},
};

/** The tenant part of `entity`'s query functions. `taken` names a function's other parameters. */
export function finderTenant(w: TsWriter, entity: MetaObject, ctx: RenderContext, ...taken: string[]): FinderTenant {
  const root = ctx.loadedRoot;
  const model = tenantModelOf(entity, root);
  const tenant = tenantOfModel(root);
  if (model === undefined || tenant === undefined) return NONE;
  const id = taken.includes("tenantId") ? "ownerTenantId" : "tenantId";
  const type = subTypeToTsType(tenant.keyField.subType);
  const drizzle = (fn: string) => w.use(fn, "drizzle-orm");
  // A tenant's own create takes no tenant, unless its rows nest and name the one they belong to.
  const stamps = stampsTenant(model) || model.ownerField !== tenant.keyField.name;

  const termOf = (scope: { ownerField: string }, builtIns: boolean, on: string): string => {
    const own = `${drizzle("eq")}(${on}.${scope.ownerField}, ${id})`;
    return builtIns ? `${drizzle("or")}(${own}, ${drizzle("isNull")}(${on}.${scope.ownerField}))` : own;
  };
  const term = (on: string, reach: FinderReach) => termOf(model, reach === "read" && readsBuiltIns(model), on);

  /** Read the row `ref` names within the tenant's reach; `values[i]` is the expression of its i-th member. */
  const check = (ref: TenantReferenceModel, values: string[]) => {
    const spec = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, effectivePackage(ref.target), ref.target.name, ctx.extStyle);
    const table = w.use(ctx.collectionName(ref.target), spec);
    const key = ref.fields.map(([, target], i) => `${drizzle("eq")}(${table}.${target}, ${values[i]})`);
    const cond = `${drizzle("and")}(${[...key, termOf(ref.scope, readsBuiltIns(ref.scope), table)].join(", ")})`;
    w.line(`const [found] = await db.select({ key: ${table}.${ref.fields[0]![1]} }).from(${table}).where(${cond}).limit(1);`);
    w.block("if (found === undefined) {", () => {
      w.line(`throw new Error("${entity.name}.${ref.fields.map(([f]) => f).join(", ")}: no such ${ref.target.name}");`);
    });
  };
  const checks = (names: ReadonlySet<string>, emit: (ref: TenantReferenceModel, written: string[]) => void) => {
    const refs = model.references
      .map((ref) => ({ ref, written: ref.fields.map(([f]) => f).filter((f) => names.has(f)) }))
      .filter((r) => r.written.length > 0);
    if (refs.length > 0) w.line("// A reference names a row this tenant may see.");
    for (const r of refs) emit(r.ref, r.written);
  };
  const wireOf = (field: string) => entity.findField(field)?.effectiveJsonName ?? field;
  const present = (exprs: string[]) => exprs.map((e) => `${e} !== undefined && ${e} !== null`).join(" && ");

  return {
    param: `${id}: ${type}, `,
    arg: `${id}, `,
    insertParam: stamps ? `${id}: ${type}, ` : "",
    builtIns: readsBuiltIns(model),
    and: (cond, on, reach) => `${drizzle("and")}(${cond}, ${term(on, reach)})`,
    where: (on, reach) => `.where(${term(on, reach)})`,
    stamped: (values) => (stamps ? `{ ...${values}, ${model.ownerField}: ${id} }` : values),
    stamp: stamps ? `, ${model.ownerField}: ${id}` : "",
    checkInsert: () => {
      if (!stamps) return;
      checks(new Set(insertSchemaFields(entity).map((f) => f.name)), (ref, written) => {
        // A member no input carries is the database's to fill, so there is no key to look up yet.
        if (written.length !== ref.fields.length) return;
        const values = written.map((f) => `validated.${f}`);
        w.block(`if (${present(values)}) {`, () => check(ref, values));
      });
    },
    checkUpdate: (key, loose = false) => {
      checks(new Set(updateSchemaFields(entity).map((f) => f.name)), (ref, written) => {
        const typeOf = (field: string) => subTypeToTsType(entity.findField(field)?.subType ?? "long");
        if (ref.fields.length === 1) {
          const value = `validated.${written[0]!}`;
          w.block(`if (${present([value])}) {`, () => check(ref, [loose ? `${value} as ${typeOf(written[0]!)}` : value]));
          return;
        }
        // The members an update leaves out keep their stored values, so the whole key is read first.
        w.block(`if (${written.map((f) => `validated.${f} !== undefined`).join(" || ")}) {`, () => {
          // A parsed subtype row and a view row are keyed by JSON name, a table row by field name.
          const current = (f: string) => memberAccess("current", loose || isWriteThrough(entity) ? wireOf(f) : f);
          w.line(`const current = await ${findByIdFnName(entity.name)}(db, ${id}, ${key});`);
          const unwritable = readsBuiltIns(model) ? ` || ${current(model.ownerField)} === null` : "";
          w.block(`if (current === null${unwritable}) {`, () => w.line("return null;"));
          const members = ref.fields.map(([f], i) => {
            const vExpr = `validated.${f}`;
            const cExpr = current(f);
            const patched = `${vExpr}${loose ? ` as ${typeOf(f)} | null` : ""}`;
            w.line(`const member${i} = ${written.includes(f) ? `${vExpr} === undefined ? ${cExpr} : ${patched}` : cExpr};`);
            return `member${i}`;
          });
          w.block(`if (${present(members)}) {`, () => check(ref, members));
        });
      });
    },
  };
}

/** True for the reference that names the tenant: a finder by it would only repeat the list. */
export function isTenantOwnerField(entity: MetaObject, field: string, ctx: RenderContext): boolean {
  const model = tenantModelOf(entity, ctx.loadedRoot);
  return model !== undefined && model.ownerField === field;
}
