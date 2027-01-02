/**
 * The write half of the contract: the unknown-field 400, validation from the metadata,
 * constraint failures that do not leak, and the hand-written business rules.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyProject, openDemo, type Demo, type ProjectCopy } from "./helpers";

let demo: Demo;
beforeAll(async () => {
  demo = await openDemo();
});
afterAll(async () => {
  await demo.close();
});

describe("unknown fields", () => {
  test("a key the entity does not declare is a 400 naming the keys, sorted", async () => {
    const res = await demo.send("POST", "/api/customers", { name: "Acme", zeta: 1, alpha: 2 });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "unknown_fields", fields: ["alpha", "zeta"] });
  });

  test("it is answered before validation, so the caller hears about the typo first", async () => {
    // `name` is missing (a validation failure) AND `nmae` is unknown: unknown_fields wins.
    const res = await demo.send("POST", "/api/customers", { nmae: "Acme" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "unknown_fields", fields: ["nmae"] });
  });

  test("a database-generated primary key is not a settable field", async () => {
    const res = await demo.send("POST", "/api/customers", { id: 999, name: "Acme" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "unknown_fields", fields: ["id"] });
  });

  test("update refuses them on both verbs, and writes nothing", async () => {
    for (const verb of ["PATCH", "PUT"] as const) {
      const res = await demo.send(verb, "/api/customers/1", { name: "Renamed", isAdmin: true });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "unknown_fields", fields: ["isAdmin"] });
    }
    expect((await demo.get("/api/customers/1")).body).toMatchObject({ name: "Harbor Bakery" });
  });

  describe('with api.unknownFields: "drop" in the project config', () => {
    let project: ProjectCopy;
    let dropping: Demo;
    beforeAll(async () => {
      project = copyProject();
      project.editConfig((config) => {
        (config["api"] as Record<string, unknown>)["unknownFields"] = "drop";
      });
      dropping = await openDemo({ projectDir: project.dir });
    });
    afterAll(async () => {
      await dropping.close();
      project.remove();
    });

    test("the undeclared key is dropped and the row is written without it", async () => {
      const res = await dropping.send("POST", "/api/customers", { name: "Acme", isAdmin: true });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: "Acme" });
      expect(res.body).not.toHaveProperty("isAdmin");
    });
  });
});

describe("validation from the metadata", () => {
  const refused = async (collection: string, body: unknown): Promise<unknown> => {
    const res = await demo.send("POST", `/api/${collection}`, body);
    expect(res.status).toBe(400);
    return res.body;
  };

  test("@required, @maxLength and validator children", async () => {
    expect(await refused("customers", { email: "ops@acme.example" })).toMatchObject({
      error: "validation",
      issues: [{ path: ["name"], code: "required" }],
    });
    expect(await refused("customers", { name: "x".repeat(121) })).toMatchObject({ error: "validation", issues: [{ path: ["name"] }] });
    expect(await refused("customers", { name: "Acme", email: "not-an-address" })).toMatchObject({
      error: "validation",
      issues: [{ path: ["email"], code: "regex" }],
    });
    expect(await refused("parts", { sku: "N-1", name: "n", unitPriceCents: 100, stockQty: -4 })).toMatchObject({
      error: "validation",
      issues: [{ path: ["stockQty"], code: "numeric" }],
    });
  });

  test("a value of the wrong type", async () => {
    expect(await refused("parts", { sku: "N-2", name: "n", unitPriceCents: "cheap" })).toMatchObject({
      error: "validation",
      issues: [{ path: ["unitPriceCents"] }],
    });
    expect(await refused("technicians", { name: "T", level: "master", hourlyRate: "12.345" })).toMatchObject({
      error: "validation",
      issues: [{ path: ["hourlyRate"] }],
    });
  });

  test("an enum value must be a declared member, and a date a real date", async () => {
    expect(await refused("customers", { name: "Acme", tier: "diamond" })).toEqual({
      error: "validation",
      issues: [{ path: ["tier"], code: "type", message: "'tier' must be one of: standard, gold, platinum" }],
    });
    expect(await refused("technicians", { name: "T", level: "master", hourlyRate: "50", hiredOn: "2026-02-31" })).toEqual({
      error: "validation",
      issues: [{ path: ["hiredOn"], code: "format", message: "'hiredOn' must be an ISO date (YYYY-MM-DD)" }],
    });
  });

  test("a value object is checked member by member", async () => {
    expect(await refused("customers", { name: "Acme", billingAddress: { street: "1 Main" } })).toMatchObject({
      error: "validation",
      issues: [{ path: ["billingAddress.city"], code: "required" }],
    });
    expect(await refused("customers", { name: "Acme", billingAddress: { street: "1 Main", city: "Town", planet: "Mars" } })).toMatchObject({
      error: "validation",
      issues: [{ path: ["billingAddress", "planet"], code: "unknown_member" }],
    });
  });

  test("a body that is not an object, and a body that is not JSON", async () => {
    expect(await refused("customers", ["Acme"])).toMatchObject({ error: "validation" });
    const res = await demo.app.inject({ method: "POST", url: "/api/customers", payload: "{not json", headers: { "content-type": "application/json" } });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_json" });
  });
});

describe("round trip", () => {
  test("create, read, update and delete through the one mount", async () => {
    const created = await demo.send("POST", "/api/customers", {
      name: "Round Trip Co",
      tier: "gold",
      billingAddress: { street: "5 Loop Road", city: "Circleville" },
    });
    expect(created.status).toBe(201);
    const row = created.body as Record<string, unknown>;
    // `active` was not sent: the metadata's @default filled it.
    expect(row).toMatchObject({ name: "Round Trip Co", tier: "gold", active: true, billingAddress: { street: "5 Loop Road", city: "Circleville" } });
    const path = `/api/customers/${String(row["id"])}`;

    expect((await demo.get(path)).body).toEqual(row);
    const patched = await demo.send("PATCH", path, { active: false });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ name: "Round Trip Co", active: false });
    expect((await demo.send("PUT", path, { tier: "platinum" })).body).toMatchObject({ tier: "platinum", active: false });

    expect((await demo.send("DELETE", path)).status).toBe(204);
    expect((await demo.get(path)).status).toBe(404);
    expect((await demo.send("DELETE", path)).status).toBe(404);
    expect((await demo.send("PATCH", path, { active: true })).status).toBe(404);
  });

  test("a decimal is exact: it goes in and comes back as a string", async () => {
    const created = await demo.send("POST", "/api/technicians", { name: "Dee", level: "journeyman", hourlyRate: "71.35" });
    expect(created.status).toBe(201);
    expect((created.body as Record<string, unknown>)["hourlyRate"]).toBe("71.35");
  });
});

describe("the id in a path", () => {
  test("a numeric key is addressed by its plain decimal form and nothing else", async () => {
    expect((await demo.get("/api/customers/1")).status).toBe(200);
    // Each of these is 1 to a lenient number parser, and none of them is the row's address.
    for (const id of ["0x1", "1e0", "1.0", "01", "+1", "%201", "1%20"]) {
      expect([id, (await demo.get(`/api/customers/${id}`)).status]).toEqual([id, 404]);
      expect([id, (await demo.send("PATCH", `/api/customers/${id}`, { name: "Renamed" })).status]).toEqual([id, 404]);
      expect([id, (await demo.send("DELETE", `/api/customers/${id}`)).status]).toEqual([id, 404]);
    }
    expect((await demo.get("/api/customers/1e400")).status).toBe(404);
    expect((await demo.get("/api/customers/1")).body).not.toMatchObject({ name: "Renamed" });
  });
});

describe("constraints the database enforces", () => {
  test("a unique violation is a 409 that says only which kind", async () => {
    const res = await demo.send("POST", "/api/parts", { sku: "BRG-6204", name: "duplicate", unitPriceCents: 1 });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "constraint_violation", constraint: "unique" });
  });

  test("a reference to a row that does not exist, and deleting a row something refers to", async () => {
    const orphan = await demo.send("POST", "/api/work_orders", { title: "Nobody's", customerId: 987654 });
    expect(orphan.status).toBe(409);
    expect(orphan.body).toEqual({ error: "constraint_violation", constraint: "foreign_key" });
    const inUse = await demo.send("DELETE", "/api/customers/2");
    expect(inUse.status).toBe(409);
    expect(inUse.body).toEqual({ error: "constraint_violation", constraint: "foreign_key" });
  });
});

describe("hand-written business rules, typed against the generated code", () => {
  test("a work order cannot be marked done with no technician", async () => {
    // Work order 7 has no technician.
    const res = await demo.send("PATCH", "/api/work_orders/7", { status: "done" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "validation",
      issues: [{ path: ["technicianId"], code: "work_order.done_needs_technician", message: "Assign a technician before marking the work order done." }],
    });
    expect((await demo.get("/api/work_orders/7")).body).toMatchObject({ status: "open" });
    // Assigning one in the same request satisfies it.
    expect((await demo.send("PATCH", "/api/work_orders/7", { status: "done", technicianId: 1 })).status).toBe(200);
    // And it holds on create too.
    expect((await demo.send("POST", "/api/work_orders", { title: "Born done", customerId: 1, status: "done" })).status).toBe(400);
  });

  test("a line cannot take a discontinued part, or more than is in stock", async () => {
    const discontinued = await demo.send("POST", "/api/work_order_lines", { workOrderId: 1, partId: 6, quantity: 1 });
    expect(discontinued.status).toBe(400);
    expect(discontinued.body).toMatchObject({
      error: "validation",
      issues: [{ path: ["partId"], code: "work_order_line.part_discontinued" }, { path: ["quantity"], code: "work_order_line.insufficient_stock" }],
    });
    // Part 5 has 3 in stock.
    expect((await demo.send("POST", "/api/work_order_lines", { workOrderId: 1, partId: 5, quantity: 4 })).body).toMatchObject({
      issues: [{ path: ["quantity"], code: "work_order_line.insufficient_stock", message: "Only 3 of PMP-W-110 in stock." }],
    });
    expect((await demo.send("POST", "/api/work_order_lines", { workOrderId: 1, partId: 5, quantity: 3 })).status).toBe(201);
  });

  test("a line that leaves its quantity out is judged at the model's default of 1", async () => {
    // Part 6 is discontinued and out of stock: both rules speak, the second about the default.
    const res = await demo.send("POST", "/api/work_order_lines", { workOrderId: 2, partId: 6 });
    expect(res.body).toMatchObject({
      issues: [{ code: "work_order_line.part_discontinued" }, { code: "work_order_line.insufficient_stock" }],
    });
    const created = await demo.send("POST", "/api/work_order_lines", { workOrderId: 2, partId: 4 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ quantity: 1 });
  });

  test("an edit that changes neither the part nor the quantity is not judged again", async () => {
    const line = (await demo.send("POST", "/api/work_order_lines", { workOrderId: 3, partId: 4, quantity: 5 })).body as { id: number };
    // Stock falls below what the line already holds, and the part is then withdrawn.
    await demo.runtime.current().om.update("Part", 4, { stockQty: 2, discontinued: true });
    expect((await demo.send("PATCH", `/api/work_order_lines/${line.id}`, { workOrderId: 4 })).status).toBe(200);
    // Asking for more is a new decision, and is judged.
    expect((await demo.send("PATCH", `/api/work_order_lines/${line.id}`, { quantity: 6 })).body).toMatchObject({
      issues: [{ code: "work_order_line.part_discontinued" }, { code: "work_order_line.insufficient_stock" }],
    });
  });

  test("a rule is not asked about a body the metadata already refuses", async () => {
    const res = await demo.send("POST", "/api/work_order_lines", { workOrderId: 1, partId: 5, quantity: 0 });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "validation", issues: [{ path: ["quantity"], code: "numeric" }] });
  });
});

describe("fields no route reads or writes", () => {
  // Credentials (a field with @secret: true or deprecated view.password) and a field marked @formExclude,
  // added to Technician. The generated routes never write any of them and never show a credential.
  let project: ProjectCopy;
  let guarded: Demo;
  let id: unknown;
  beforeAll(async () => {
    project = copyProject();
    project.editModel(
      "- field.date: { name: hiredOn, filterable: true }",
      [
        "- field.date: { name: hiredOn, filterable: true }",
        "          - field.string:",
        "              name: portalSecret",
        "              maxLength: 200",
        "              filterable: true",
        "              children:",
        "                - view.password: { name: masked }",
        "          - field.string: { name: apiToken, maxLength: 200, secret: true, filterable: true }",
        "          - field.string: { name: payrollCode, maxLength: 20, formExclude: true }",
      ].join("\n"),
    );
    guarded = await openDemo({ projectDir: project.dir });
    // The application's own code is what writes them.
    const written = await guarded.runtime.current().om.create("Technician", {
      name: "Eve Castellan", level: "master", hourlyRate: "90.00", portalSecret: "s3cret-hash", apiToken: "tok-99", payrollCode: "P-17",
    });
    id = written["id"];
  });
  afterAll(async () => {
    await guarded.close();
    project.remove();
  });

  test("a credential is in no response: get, list, create or update", async () => {
    const one = await guarded.get(`/api/technicians/${String(id)}`);
    expect(one.body).toMatchObject({ name: "Eve Castellan", payrollCode: "P-17" });
    expect(one.body).not.toHaveProperty("portalSecret");
    expect(one.body).not.toHaveProperty("apiToken");

    const list = await guarded.get("/api/technicians?filter[name]=Eve%20Castellan&withCount=1");
    expect(JSON.stringify(list.body)).not.toContain("s3cret-hash");
    expect(JSON.stringify(list.body)).not.toContain("portalSecret");
    expect(JSON.stringify(list.body)).not.toContain("tok-99");
    expect(JSON.stringify(list.body)).not.toContain("apiToken");

    const updated = await guarded.send("PATCH", `/api/technicians/${String(id)}`, { level: "journeyman" });
    expect(updated.status).toBe(200);
    expect(updated.body).not.toHaveProperty("portalSecret");
    expect(updated.body).not.toHaveProperty("apiToken");

    const created = await guarded.send("POST", "/api/technicians", { name: "Finn Aldous", level: "apprentice", hourlyRate: "30.00" });
    expect(created.status).toBe(201);
    expect(created.body).not.toHaveProperty("portalSecret");
    expect(created.body).not.toHaveProperty("apiToken");
  });

  test("a credential cannot be filtered or sorted on, even when the model marks it @filterable", async () => {
    // Otherwise `like` reads it out a prefix at a time, with no response ever showing it.
    for (const field of ["portalSecret", "apiToken"]) {
      const filtered = await guarded.get(`/api/technicians?filter[${field}][like]=s3%25`);
      expect(filtered.status).toBe(400);
      expect(filtered.body).toMatchObject({ error: "invalid_filter_field", field, allowed: ["name", "level", "hourlyRate", "hiredOn"] });
      const sorted = await guarded.get(`/api/technicians?sort=${field}:asc`);
      expect(sorted.status).toBe(400);
      expect(sorted.body).toMatchObject({ error: "invalid_sort" });
    }
  });

  test("neither can be set through a route, and the stored values stand", async () => {
    for (const body of [{ portalSecret: "mine-now" }, { apiToken: "hijacked" }, { payrollCode: "P-99" }]) {
      const res = await guarded.send("PATCH", `/api/technicians/${String(id)}`, body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "unknown_fields", fields: Object.keys(body) });
    }
    const stored = await guarded.runtime.current().om.findById("Technician", id);
    expect(stored).toMatchObject({ portalSecret: "s3cret-hash", apiToken: "tok-99", payrollCode: "P-17" });
  });
});

describe("undeclared members inside lists of value objects", () => {
  let project: ProjectCopy;
  let listed: Demo;
  beforeAll(async () => {
    project = copyProject();
    project.editModel(
      "    - object.entity:\n        name: Customer",
      [
        "    - object.value:",
        "        name: Stop",
        "        children:",
        "          - field.string: { name: label, required: true, maxLength: 80 }",
        "    - object.value:",
        "        name: Route",
        "        children:",
        "          - field.string: { name: name, required: true, maxLength: 80 }",
        "          - field.object: { name: stops, objectRef: Stop, isArray: true }",
        "    - object.entity:",
        "        name: Customer",
      ].join("\n"),
    );
    project.editModel(
      "- field.object: { name: billingAddress, objectRef: Address, storage: jsonb }",
      [
        "- field.object: { name: billingAddress, objectRef: Address, storage: jsonb }",
        "          - field.object: { name: shippingAddresses, objectRef: Address, isArray: true, storage: jsonb }",
        "          - field.object: { name: routes, objectRef: Route, isArray: true, storage: jsonb }",
      ].join("\n"),
    );
    listed = await openDemo({ projectDir: project.dir });
  });
  afterAll(async () => {
    await listed.close();
    project.remove();
  });

  test("an undeclared member inside a list of value objects is refused, naming the member and its place", async () => {
    const res = await listed.send("POST", "/api/customers", {
      name: "List Co",
      shippingAddresses: [
        { street: "1 Main", city: "Town" },
        { street: "2 Oak", city: "Ville", planet: "Mars" },
      ],
    });
    expect(res.status).toBe(400);
    const body = res.body as { error: string; issues: Array<{ path: string[]; code: string; message: string }> };
    expect(body.error).toBe("validation");
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0]).toMatchObject({ path: ["shippingAddresses", "1", "planet"], code: "unknown_member" });
    expect(body.issues[0]?.message).toContain("planet");
    expect(body.issues[0]?.message).toContain("shippingAddresses[1]");
    const found = await listed.get("/api/customers?filter[name][eq]=List%20Co");
    expect(found.body).toEqual([]);
  });

  test("an undeclared member inside a list inside a value object inside a list is refused too", async () => {
    const res = await listed.send("POST", "/api/customers", {
      name: "Nested List Co",
      routes: [
        { name: "North", stops: [{ label: "Depot" }, { label: "Harbor", dock: 9 }] },
      ],
    });
    expect(res.status).toBe(400);
    const body = res.body as { error: string; issues: Array<{ path: string[]; code: string; message: string }> };
    expect(body.error).toBe("validation");
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0]).toMatchObject({ path: ["routes", "0", "stops", "1", "dock"], code: "unknown_member" });
    expect(body.issues[0]?.message).toContain("dock");
    expect(body.issues[0]?.message).toContain("routes[0].stops[1]");
  });

  test("PATCH refuses an undeclared member inside a list and leaves the stored row untouched", async () => {
    const created = await listed.send("POST", "/api/customers", {
      name: "Patch List Co",
      shippingAddresses: [{ street: "1 Main", city: "Town" }],
      routes: [{ name: "East", stops: [{ label: "Gate" }] }],
    });
    expect(created.status).toBe(201);
    const id = String((created.body as Record<string, unknown>)["id"]);

    const bad = await listed.send("PATCH", `/api/customers/${id}`, {
      shippingAddresses: [{ street: "1 Main", city: "Town", galaxy: "Milky Way" }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({
      error: "validation",
      issues: [{ path: ["shippingAddresses", "0", "galaxy"], code: "unknown_member" }],
    });
    expect((await listed.get(`/api/customers/${id}`)).body).toMatchObject({
      shippingAddresses: [{ street: "1 Main", city: "Town" }],
      routes: [{ name: "East", stops: [{ label: "Gate" }] }],
    });
  });
});
