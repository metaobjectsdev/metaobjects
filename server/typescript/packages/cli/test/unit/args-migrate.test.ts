import { describe, test, expect } from "bun:test";
import { parseMigrateArgs } from "../../src/lib/args.js";

describe("parseMigrateArgs", () => {
  test("default flags", () => {
    expect(parseMigrateArgs([])).toEqual({
      db: undefined,
      dialect: undefined,
      format: undefined,
      outDir: undefined,
      slug: undefined,
      allow: [],
      onAmbiguous: undefined,
      renames: [],
      dryRun: false,
      d1Binding: undefined,
      remote: false,
      apply: false,
      rollback: undefined,
      yes: false,
      fromDb: false,
      baseline: false,
      applyPending: false,
      status: false,
    });
  });

  test("--rollback captures the target", () => {
    expect(parseMigrateArgs(["--rollback", "20260101000000-init"]).rollback).toBe("20260101000000-init");
  });

  test("--rollback and --apply are mutually exclusive", () => {
    expect(() => parseMigrateArgs(["--rollback", "x", "--apply"])).toThrow(/mutually exclusive/i);
  });

  test("--db URL", () => {
    expect(parseMigrateArgs(["--db", "file:./test.db"]).db).toBe("file:./test.db");
  });

  test("--dialect sqlite|postgres", () => {
    expect(parseMigrateArgs(["--dialect", "sqlite"]).dialect).toBe("sqlite");
    expect(parseMigrateArgs(["--dialect", "postgres"]).dialect).toBe("postgres");
  });

  test("--dialect invalid throws", () => {
    expect(() => parseMigrateArgs(["--dialect", "mysql"])).toThrow(/dialect/i);
  });

  test("--out-dir", () => {
    expect(parseMigrateArgs(["--out-dir", "./migrations"]).outDir).toBe("./migrations");
  });

  test("--slug", () => {
    expect(parseMigrateArgs(["--slug", "add-user-email"]).slug).toBe("add-user-email");
  });

  test("--allow CSV parses into array", () => {
    const r = parseMigrateArgs(["--allow", "drop-column,drop-table"]);
    expect(r.allow).toEqual(["drop-column", "drop-table"]);
  });

  test("--allow single token", () => {
    expect(parseMigrateArgs(["--allow", "drop-column"]).allow).toEqual(["drop-column"]);
  });

  test("--allow with a full name permits one drop; an absent schema is public", () => {
    expect(parseMigrateArgs(["--allow", "drop-column:public.customers.email,drop-column:customers.fax,drop-table:crm.old"]).allow)
      .toEqual(["drop-column:public.customers.email", "drop-column:public.customers.fax", "drop-table:crm.old"]);
  });

  test("--allow with a name that is not complete, or on a token that takes none, throws", () => {
    expect(() => parseMigrateArgs(["--allow", "drop-column:email"])).toThrow("expected drop-column:schema.table.column");
    expect(() => parseMigrateArgs(["--allow", "drop-table:"])).toThrow("expected drop-table:schema.table");
    expect(() => parseMigrateArgs(["--allow", "drop-column:public.customers.email.old"])).toThrow("expected drop-column:schema.table.column");
    expect(() => parseMigrateArgs(["--allow", "drop-table:public.customers.email"])).toThrow("expected drop-table:schema.table");
    expect(() => parseMigrateArgs(["--allow", "drop-index:public.customers.ix"])).toThrow(/invalid --allow token/);
  });

  test("--allow invalid token throws", () => {
    expect(() => parseMigrateArgs(["--allow", "drop-column,burn-everything"])).toThrow(/allow.*burn-everything/i);
  });

  test("--on-ambiguous abort|rename|drop-add", () => {
    expect(parseMigrateArgs(["--on-ambiguous", "abort"]).onAmbiguous).toBe("abort");
    expect(parseMigrateArgs(["--on-ambiguous", "rename"]).onAmbiguous).toBe("rename");
    expect(parseMigrateArgs(["--on-ambiguous", "drop-add"]).onAmbiguous).toBe("drop-add");
  });

  test("--on-ambiguous invalid throws", () => {
    expect(() => parseMigrateArgs(["--on-ambiguous", "guess"])).toThrow(/on-ambiguous/i);
  });

  test("--dry-run", () => {
    expect(parseMigrateArgs(["--dry-run"]).dryRun).toBe(true);
  });

  test("unknown flag throws", () => {
    expect(() => parseMigrateArgs(["--foo"])).toThrow(/unknown flag --foo for `meta migrate`\. Valid flags: .*--slug/);
  });
});

describe("parseMigrateArgs (d1 flags)", () => {
  test("accepts --dialect d1", () => {
    const flags = parseMigrateArgs(["--dialect", "d1"]);
    expect(flags.dialect).toBe("d1");
  });

  test("captures --d1 binding name", () => {
    const flags = parseMigrateArgs(["--dialect", "d1", "--d1", "MYDB"]);
    expect(flags.d1Binding).toBe("MYDB");
  });

  test("captures --remote as a boolean", () => {
    expect(parseMigrateArgs(["--dialect", "d1", "--remote"]).remote).toBe(true);
    expect(parseMigrateArgs(["--dialect", "d1"]).remote).toBe(false);
  });

  test("captures --apply as a boolean", () => {
    expect(parseMigrateArgs(["--dialect", "d1", "--apply"]).apply).toBe(true);
    expect(parseMigrateArgs(["--dialect", "d1"]).apply).toBe(false);
  });

  test("captures --yes as a boolean", () => {
    expect(parseMigrateArgs(["--dialect", "d1", "--yes"]).yes).toBe(true);
    expect(parseMigrateArgs(["--dialect", "d1"]).yes).toBe(false);
  });

  test("rejects unknown dialect", () => {
    expect(() => parseMigrateArgs(["--dialect", "mssql"])).toThrow(/invalid --dialect 'mssql'; expected/);
  });

  test("refuses mysql by name: a codegen dialect, not a schema dialect", () => {
    expect(() => parseMigrateArgs(["--dialect", "mysql"])).toThrow(/does not own a MySQL schema/);
  });

  test("--rename-table and --rename-column, repeatable, with optional schema", () => {
    expect(parseMigrateArgs([
      "--rename-table", "stop=port_call",
      "--rename-table", "ops.leg=shipment_leg",
      "--rename-column", "shipment.origin_city=origin_port",
      "--rename-column", "ops.shipment_leg.seq=sequence",
    ]).renames).toEqual([
      { kind: "table", from: "stop", to: "port_call" },
      { kind: "table", schema: "ops", from: "leg", to: "shipment_leg" },
      { kind: "column", table: "shipment", from: "origin_city", to: "origin_port" },
      { kind: "column", schema: "ops", table: "shipment_leg", from: "seq", to: "sequence" },
    ]);
  });

  test("malformed renames are refused with the expected shape", () => {
    for (const bad of ["stop", "stop=", "=port_call", "a.b.c=d", "stop=ops.port_call", "orders=orders=archive"]) {
      expect(() => parseMigrateArgs(["--rename-table", bad])).toThrow(/expected \[schema\.\]old=new/);
    }
    for (const bad of ["origin_city=origin_port", "a.b.c.d=e", "shipment.=x", "shipment.a=b.c"]) {
      expect(() => parseMigrateArgs(["--rename-column", bad])).toThrow(/expected \[schema\.\]table\.old=new/);
    }
  });
});
