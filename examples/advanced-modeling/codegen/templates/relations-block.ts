// Relations block template — emits the Drizzle relations() block for one entity.
// Derived from the RelationMap pre-pass (relation-resolver.ts).

import type { Frag } from "@metaobjectsdev/codegen-ts/engine";
import { TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject } from "@metaobjectsdev/metadata";
import { CARDINALITY_ONE, CARDINALITY_MANY } from "@metaobjectsdev/metadata";
import { type RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { crossEntitySpecifier } from "@metaobjectsdev/codegen-ts/engine";
import type { RelationEntry } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";
import { tphStorageObject } from "@metaobjectsdev/codegen-ts/engine";
import { tphColumnPlan } from "./tph-discriminator.js";
import { pkInfoOf } from "@metaobjectsdev/codegen-ts/engine";

/**
 * Render the relations() block for one entity.
 * Returns null if the entity has no relations to emit.
 */
export function renderRelationsBlock(entity: MetaObject, ctx: RenderContext): Frag | null {
  const w = new TsWriter();
  return writeRelationsBlock(w, entity, ctx) ? w.toFrag() : null;
}

/** Write the relations() block into `w`; false, with nothing written, when there is none. */
export function writeRelationsBlock(w: TsWriter, entity: MetaObject, ctx: RenderContext): boolean {
  const entries = ctx.relationMap.get(entity.name);
  if (!entries || entries.length === 0) return false;

  const varName = ctx.collectionName(entity);
  const relationsFn = w.use("relations", "drizzle-orm");
  const relationsVarName = `${varName}Relations`;

  const hasOne = entries.some((e) => e.cardinality === CARDINALITY_ONE);
  const hasMany = entries.some((e) => e.cardinality === CARDINALITY_MANY);

  const paramParts: string[] = [];
  if (hasOne) paramParts.push("one");
  if (hasMany) paramParts.push("many");
  const params = `{ ${paramParts.join(", ")} }`;

  const thisEntityPackage = effectivePackage(entity);
  w.blank();
  w.block(`export const ${relationsVarName} = ${relationsFn}(${varName}, (${params}) => ({`, () => {
    for (const entry of entries) {
      w.line(relationEntry(w, entry, ctx, entity, varName, thisEntityPackage), ",");
    }
  }, "}));");
  return true;
}

function relationEntry(
  w: TsWriter,
  entry: RelationEntry,
  ctx: RenderContext,
  thisEntity: MetaObject,
  thisVarName: string,
  thisEntityPackage: string | undefined,
): string {
  // FR-018 M:N: the source navigates through the junction table, so the Drizzle
  // many() targets the JUNCTION, not the target entity (the relational query API
  // then hops junction → target via the junction's one() sides). The
  // mountM2mRoute the routes generator emits performs the flattened two-stage
  // traversal for the REST contract.
  if (entry.cardinality === CARDINALITY_MANY && entry.junctionEntity !== undefined && entry.junction !== undefined) {
    const junctionSpec = crossEntitySpecifier(
      ctx.outputLayout,
      thisEntityPackage,
      effectivePackage(entry.junction),
      entry.junctionEntity,
      ctx.extStyle,
    );
    return `${entry.name}: many(${w.use(ctx.collectionName(entry.junction), junctionSpec)})`;
  }

  // Bind to the table that stores the target's rows: a TPH subtype's module has no
  // table const, so a navigation onto `Carrier` binds `parties` from `Party`.
  const targetTable = tphStorageObject(entry.target);
  const targetTableEntity = targetTable.name;
  // A navigation onto this entity's OWN table (`Order.parent`, or a TPH base onto one of
  // its subtypes) names the local const: importing it from this very module clashes with
  // its declaration (TS2440). Otherwise the writer collects the cross-entity import.
  const targetVar = targetTable === thisEntity
    ? thisVarName
    : w.use(ctx.collectionName(targetTable), crossEntitySpecifier(
      ctx.outputLayout,
      thisEntityPackage,
      effectivePackage(targetTable),
      targetTableEntity,
      ctx.extStyle,
    ));

  if (entry.cardinality === CARDINALITY_ONE) {
    const plan = tphColumnPlan(thisEntity, ctx.loadedRoot, ctx.columnNamingStrategy);
    const pairs = entry.keyPairs
      ?? [{ field: entry.fkField ?? "id", targetField: pkInfoOf(targetTable)?.fieldName ?? "id" }];
    const fields = pairs.map((p) => `${thisVarName}.${plan.keyFor(entry.source ?? thisEntity, p.field)}`).join(", ");
    const references = pairs.map((p) => `${targetVar}.${p.targetField}`).join(", ");
    return `${entry.name}: one(${targetVar}, { fields: [${fields}], references: [${references}] })`;
  }
  return `${entry.name}: many(${targetVar})`;
}
