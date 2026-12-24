import type { MetaObject } from "@metaobjectsdev/metadata";
import { getPkFields, hasGeneratedForm, isAppendOnlyObject, isTphSubtype, servesClientTier } from "@metaobjectsdev/codegen-ts/engine";
import { hasDataGridLayout } from "./data-grid-gate.js";

/**
 * True when a record-admin screen can be derived for `entity`: it is a client of a route
 * (`servesClientTier`), the form generator writes it a form (`hasGeneratedForm`), it
 * declares a `layout.dataGrid` to list through, and declares a primary key of one field it
 * has: the screen addresses a row by that key. A composite key gets no screen, and neither
 * does an entity with no declared key, whose `id` fallback the row type does not type as a
 * key.
 *
 * A TPH subtype is left out: its grid is opt-in (`tphSubtypeGrids`), and its rows live in
 * the base's polymorphic grid, which has no form to edit them with. A screen for a TPH
 * hierarchy needs the subtype choice the UI vocabulary will add.
 *
 * An append-only object is left out: the screen edits and deletes rows, and it allows neither.
 */
export function hasRecordAdminScreen(entity: MetaObject): boolean {
  const pk = getPkFields(entity);
  return servesClientTier(entity)
    && hasGeneratedForm(entity)
    && !isAppendOnlyObject(entity)
    && hasDataGridLayout(entity)
    && !isTphSubtype(entity)
    && pk.length === 1
    && entity.findField(pk[0]!) !== undefined;
}
