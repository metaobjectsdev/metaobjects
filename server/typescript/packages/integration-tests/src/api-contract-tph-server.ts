// api-contract-tph-server.ts — the HAND-ROLLED reference lane for the FR-017
// TPH (table-per-hierarchy) contract. The single Drizzle `auths` table + the
// polymorphic / per-subtype route wiring here are declared by hand (not emitted
// by codegen), so the two lanes are independent witnesses of the same contract.
// Both mount the shared `mountCrudRoutes` runtime helper with the
// `discriminator` option — that helper IS the cross-port per-subtype scoping
// semantics, exercised here directly.

import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { pgTable, bigserial, text, varchar, integer, numeric, timestamp, check } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  mountCrudRoutes,
  parseDecimalInput,
  type FilterAllowlist,
  type SortAllowlist,
} from "@metaobjectsdev/runtime-ts/drizzle-fastify";
import { bigintAsNumberTypes } from "./pg-bigint-number-types.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { nearestWireFormat } from "./load-metadata.ts";
import { API_CONTRACT_TPH_DIR } from "./paths.ts";
import { seedTph, type TphSeed } from "./api-contract-tph-generated-server.ts";

export interface TphServerHandle {
  baseUrl: string;
  applySeed(seed: TphSeed): Promise<void>;
  close(): Promise<void>;
}

// Hand-declared single TPH table (the reference, not the emitted one). The
// subtype-only columns are nullable; the base columns follow their @required.
const auths = pgTable(
  "auths",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    type: text("type", { enum: ["Bridge", "Coupon", "Permit"] as const }),
    reference: varchar("reference", { length: 80 }).notNull(),
    quantity: integer("quantity"),
    couponAmount: numeric("coupon_amount", { precision: 10, scale: 2 }),
    approver: varchar("approver", { length: 80 }),
    // FR-037 R1 — the @mutability "writeOnce" column (declared on the TPH base, so
    // every subtype has it).
    issuedCurrency: varchar("issued_currency", { length: 3 }),
    // #203 / ADR-0045 — @autoSet timestamp columns (TPH leg). Nullable at the
    // DDL tier; the seed / POST / PATCH paths always supply a value via the
    // per-subtype Zod schemas below (mirrors api-contract-server.ts).
    autoCreatedAt: timestamp("auto_created_at", { mode: "string" }),
    autoUpdatedAt: timestamp("auto_updated_at", { mode: "string" }),
  },
  () => [check("chk_auths_type", sql`type IN ('Bridge', 'Coupon', 'Permit')`)],
);

// Base entity: polymorphic read surface only (no polymorphic create).
const AuthInsertSchema = z.object({
  type: z.enum(["Bridge", "Coupon", "Permit"]).optional(),
  reference: z.string().min(1).max(80),
});
const AuthUpdateSchema = AuthInsertSchema.partial();
const AuthFilterAllowlist = {
  id: { ops: ["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"] as const, subType: "number" as const, leadingWildcard: false },
  // The discriminator is a string-backed enum, so it takes the enum band — FR-017 has the
  // base collection filter by it (tph-base-filter-by-discriminator.yaml). An empty op list
  // here answered that with invalid_filter_op while the generated lane answered 200.
  type: { ops: ["eq", "ne", "in", "like", "isNull"] as const, subType: "string" as const, leadingWildcard: false },
  reference: { ops: ["eq", "ne", "in", "like", "isNull"] as const, subType: "string" as const, leadingWildcard: false },
} as const satisfies FilterAllowlist;
const AuthSortAllowlist = { id: {}, type: {}, reference: {} } as const satisfies SortAllowlist;

// #203 / ADR-0045 — @autoSet timestamp shapes (TPH leg), mirroring the generated
// per-subtype Insert/Update Zod schemas: INSERT stamps BOTH onCreate + onUpdate
// columns to the SAME captured now() (caller-supplied values ignored); UPDATE
// OMITS the onCreate column entirely (immutable) and stamps onUpdate to a fresh
// now() on every call. mountCrudRoutes has no metadata awareness, so the
// stamping must live in these hand-written schemas (the reference server IS the
// stamping authority for this lane, same as api-contract-server.ts).
const autoSetInsertShape = {
  autoCreatedAt: z.string().optional().transform(() => new Date().toISOString()),
  autoUpdatedAt: z.string().optional().transform(() => new Date().toISOString()),
};
const autoSetUpdateShape = {
  autoUpdatedAt: z.string().optional().transform(() => new Date().toISOString()),
};

// FR-037 R1 — the @mutability "writeOnce" shape. It appears in the INSERT shapes and
// has NO update counterpart, which IS the mode: settable exactly once, then excluded
// from the update shape so a presented value is stripped rather than rejected. The
// deliberate absence of a `writeOnceUpdateShape` is the enforcement — mirroring how
// autoSetUpdateShape above omits the onCreate column.
const writeOnceInsertShape = {
  issuedCurrency: z.string().max(3).nullable().optional(),
};

// CouponAuth.couponAmount is decimal(10,2): a string or a JSON number in, its canonical string
// stored, and a value the column would round or overflow refused (ADR-0019 Amendment 1, W2/W3),
// as the generated write schema does it.
const couponAmount = z
  .union([z.string(), z.number()])
  .transform((v, ctx) => {
    const c = parseDecimalInput(v);
    const m = c === undefined ? null : /^-?(0|[1-9][0-9]{0,7})(?:\.([0-9]{1,2}))?$/.exec(c);
    if (c === undefined || m === null) {
      ctx.addIssue({ code: "custom", message: "Not a decimal(10,2) value" });
      return z.NEVER;
    }
    return c;
  })
  .nullable()
  .optional();
const DECIMAL_COLUMNS = ["couponAmount"] as const;
// The decimal output form is the corpus's own `wire` setting (ADR-0019 Amendment 2), read from
// its .metaobjects/config.json like the generated lanes, never a literal here.
const DECIMAL_WIRE = nearestWireFormat(API_CONTRACT_TPH_DIR).decimals;

// Per-subtype insert schemas (discriminator pinned, omitted at the route boundary).
const BridgeInsert = z.object({ reference: z.string().min(1).max(80), quantity: z.number().int(), ...writeOnceInsertShape, ...autoSetInsertShape });
const CouponInsert = z.object({ reference: z.string().min(1).max(80), couponAmount, ...writeOnceInsertShape, ...autoSetInsertShape });
const PermitInsert = z.object({ reference: z.string().min(1).max(80), approver: z.string().max(80).nullable().optional(), ...writeOnceInsertShape, ...autoSetInsertShape });

// Per-subtype update schemas — NOT derived via `<Insert>.partial()` (that would
// carry autoCreatedAt's stamping transform into every PATCH, re-writing the
// creation timestamp on every update — the exact lost-update bug this gate
// exists to catch). Declared explicitly instead, omitting autoCreatedAt.
const BridgeUpdate = z.object({ reference: z.string().min(1).max(80).optional(), quantity: z.number().int().optional(), ...autoSetUpdateShape });
const CouponUpdate = z.object({ reference: z.string().min(1).max(80).optional(), couponAmount, ...autoSetUpdateShape });
const PermitUpdate = z.object({ reference: z.string().min(1).max(80).optional(), approver: z.string().max(80).nullable().optional(), ...autoSetUpdateShape });

const numberOps = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"] as const;
const stringOps = ["eq", "ne", "in", "like", "isNull"] as const;
const BridgeFilterAllowlist = {
  id: { ops: numberOps, subType: "number" as const, leadingWildcard: false },
  reference: { ops: stringOps, subType: "string" as const, leadingWildcard: false },
  quantity: { ops: numberOps, subType: "number" as const, leadingWildcard: false },
} as const satisfies FilterAllowlist;
const CouponFilterAllowlist = {
  id: { ops: numberOps, subType: "number" as const, leadingWildcard: false },
  reference: { ops: stringOps, subType: "string" as const, leadingWildcard: false },
  couponAmount: { ops: numberOps, subType: "number" as const, leadingWildcard: false, format: "decimal" as const },
} as const satisfies FilterAllowlist;
const PermitFilterAllowlist = {
  id: { ops: numberOps, subType: "number" as const, leadingWildcard: false },
  reference: { ops: stringOps, subType: "string" as const, leadingWildcard: false },
  approver: { ops: stringOps, subType: "string" as const, leadingWildcard: false },
} as const satisfies FilterAllowlist;
const BridgeSortAllowlist = { id: {}, reference: {}, quantity: {} } as const satisfies SortAllowlist;
const PermitSortAllowlist = { id: {}, reference: {}, approver: {} } as const satisfies SortAllowlist;
const CouponSortAllowlist = { id: {}, reference: {} } as const satisfies SortAllowlist;

// `api.unknownFields` at its default, `reject`, which this corpus does not change: every
// field the hierarchy declares, so a sibling subtype's column is dropped on another subtype's
// route rather than refused, as the generated per-subtype mounts have it.
const KNOWN_FIELDS = [
  "id", "type", "reference", "issuedCurrency", "autoCreatedAt", "autoUpdatedAt",
  "quantity", "couponAmount", "approver",
] as const;

export async function startTphServer(connectionUri: string): Promise<TphServerHandle> {
  const pool = new pg.Pool({ connectionString: connectionUri, types: bigintAsNumberTypes });
  const closePool = pgPoolCloser(pool);
  const db = drizzle(pool);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS "auths" (
      "id"              bigserial PRIMARY KEY,
      "type"            text,
      "reference"       varchar(80) NOT NULL,
      "quantity"        integer,
      "coupon_amount"    numeric(10,2),
      "approver"        varchar(80),
      "issued_currency" varchar(3),
      "auto_created_at" timestamp,
      "auto_updated_at" timestamp
    )`);

  const fastify = Fastify();
  await fastify.register(
    async (instance) => {
      mountCrudRoutes({
        fastify: instance, path: "/auths", db, table: auths,
        insertSchema: AuthInsertSchema, updateSchema: AuthUpdateSchema,
        filterAllowlist: AuthFilterAllowlist, sortAllowlist: AuthSortAllowlist,
        dialect: "postgres", expose: ["list", "get"], decimalColumns: DECIMAL_COLUMNS, decimalWire: DECIMAL_WIRE,
      });
      mountCrudRoutes({
        fastify: instance, path: "/auths/bridge", db, table: auths,
        insertSchema: BridgeInsert, updateSchema: BridgeUpdate,
        filterAllowlist: BridgeFilterAllowlist, sortAllowlist: BridgeSortAllowlist,
        dialect: "postgres", discriminator: { column: "type", value: "Bridge" }, knownFields: KNOWN_FIELDS,
      });
      mountCrudRoutes({
        fastify: instance, path: "/auths/coupon", db, table: auths,
        insertSchema: CouponInsert, updateSchema: CouponUpdate,
        filterAllowlist: CouponFilterAllowlist, sortAllowlist: CouponSortAllowlist,
        dialect: "postgres", discriminator: { column: "type", value: "Coupon" }, knownFields: KNOWN_FIELDS, decimalColumns: DECIMAL_COLUMNS, decimalWire: DECIMAL_WIRE,
      });
      mountCrudRoutes({
        fastify: instance, path: "/auths/permit", db, table: auths,
        insertSchema: PermitInsert, updateSchema: PermitUpdate,
        filterAllowlist: PermitFilterAllowlist, sortAllowlist: PermitSortAllowlist,
        dialect: "postgres", discriminator: { column: "type", value: "Permit" }, knownFields: KNOWN_FIELDS,
      });
    },
    { prefix: "/api" },
  );
  await fastify.ready();
  const baseUrl = await fastify.listen({ host: "127.0.0.1", port: 0 });

  return {
    baseUrl,
    applySeed: async (seed: TphSeed) => { await seedTph(connectionUri, seed); },
    close: async () => { await fastify.close(); await closePool(); },
  };
}
