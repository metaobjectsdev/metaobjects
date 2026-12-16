// The names a role is known by outside the model (ADR-0070): its login wherever a product has
// users, and the key each secret output it holds on a resource is kept under. Both are derived
// from the model alone (system, role, resource, output), never read from it, and never carry a
// value. `meta migrate` reads them to connect as the role granted `owner` on a database (round 2
// design slice 6, part 2); the delivery pack's names contract re-exports them, so a login the
// provisioning step creates and the login migrate connects as cannot come to differ.

import { toSnakeCase } from "../../naming.js";
import type { MetaData } from "../../shared/meta-data.js";

/** The output a login's password is kept under: `roleSecretKey(role, resource, ROLE_PASSWORD_OUTPUT)`. */
export const ROLE_PASSWORD_OUTPUT = "password";

const upper = (s: string): string => toSnakeCase(s).toUpperCase();

/** The system a role belongs to: its parent. */
function systemOf(role: MetaData): MetaData {
  const system = role.parent;
  if (system === undefined) throw new Error(`role "${role.name}" has no system`);
  return system;
}

/** A role's name wherever a product has users: `<system>_<role>` (`parcels_migrator`). */
export function roleLoginName(role: MetaData): string {
  return `${toSnakeCase(systemOf(role).name)}_${toSnakeCase(role.name)}`;
}

/**
 * The key a role's secret output of a resource is kept under: `<SYSTEM>_<ROLE>_<RESOURCE>_<OUTPUT>`
 * (`PARCELS_MIGRATOR_DB_PASSWORD`).
 */
export function roleSecretKey(role: MetaData, resource: MetaData, output: string): string {
  return `${upper(systemOf(role).name)}_${upper(role.name)}_${upper(resource.name)}_${upper(output)}`;
}

/** The environment variable a key-store key is read from: the key itself when it is a valid name. */
export function keyVariable(key: string): string {
  const v = key.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase();
  return /^[0-9]/.test(v) ? `_${v}` : v;
}
