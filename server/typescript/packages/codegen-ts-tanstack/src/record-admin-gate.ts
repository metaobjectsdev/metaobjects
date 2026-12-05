import type { MetaObject } from "@metaobjectsdev/metadata";
import { DEFAULT_ID_FIELD, getPkFields, hasGeneratedForm, isTphSubtype, servesClientTier } from "@metaobjectsdev/codegen-ts/engine";
import { hasDataGridLayout } from "./data-grid-gate.js";

/**
 * True when a record-admin screen can be derived for `entity`: it is a client of a route
 * (`servesClientTier`), the form generator writes it a form (`hasGeneratedForm`), it
 * declares a `layout.dataGrid` to list through, and its key is one field the entity has:
 * the generated update hook addresses a row by one field (the declared key, or `id` when
 * none is declared, as the hooks themselves fall back), so a composite key, or no key and
 * no `id` field, gets no screen.
 *
 * A TPH subtype is left out: its grid is opt-in (`tphSubtypeGrids`), and its rows live in
 * the base's polymorphic grid, which has no form to edit them with. A screen for a TPH
 * hierarchy needs the subtype choice the UI vocabulary will add.
 */
export function hasRecordAdminScreen(entity: MetaObject): boolean {
  const pk = getPkFields(entity);
  return servesClientTier(entity)
    && hasGeneratedForm(entity)
    && hasDataGridLayout(entity)
    && !isTphSubtype(entity)
    && pk.length <= 1
    && entity.findField(pk[0] ?? DEFAULT_ID_FIELD) !== undefined;
}
