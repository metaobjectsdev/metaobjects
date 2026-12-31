// The doors of `@jsonName` (ADR-0079), TypeScript's server side: fixtures/json-name-conformance/doors.
// Every HTTP case runs on the flat routes and on the service, each on Fastify and on Hono, against
// one generated tree per lane, and every route those trees mount is called by some case.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { proveCase, proveTogether } from "@metaobjectsdev/conformance/proof";
import { DOORS, DOOR_LANES, languageCase, loadDoorsModel, startDoorsApi, type DoorCase, type DoorLane, type DoorRequest, type DoorsApi, type Row } from "../src/json-name-doors.ts";

setDefaultTimeout(120_000);

const HTTP = DOORS.cases.filter((c) => c.kind === "http");
/** The cases only the flat Hono routes have: they write a hierarchy as one resource. */
const HONO = languageCase("typescript-hono-routes");
const casesOf = (lane: DoorLane): readonly DoorCase[] => (lane === "routes-hono" ? [...HTTP, HONO] : HTTP);
const proofs = new Map(HTTP.map((c) => [c.name, proveTogether(`json-name-conformance/doors/cases#${c.name}`, DOOR_LANES.length)]));
proofs.set(HONO.name, () => proveCase(`json-name-conformance/doors/language#${HONO.name}`));

/** What a lane does not mount, and why: a request of a case that needs it is left out there. */
const NOT_MOUNTED: Readonly<Record<DoorLane, readonly { readonly path: RegExp; readonly why: string }[]>> = {
  routes: [{ path: /\/(search\/labels|items\/\d+\/label)/, why: "declared operations are the service's" }],
  "routes-hono": [
    { path: /\/(search\/labels|items\/\d+\/label)/, why: "declared operations are the service's" },
    { path: /\/assets\/(bridge|tunnel|road)/, why: "the flat Hono routes serve a hierarchy as one resource" },
    { path: /\/sites\/\d+\/assets/, why: "the flat Hono routes mount no many-to-many reads" },
  ],
  service: [],
  "service-hono": [],
};

const started = new Map<string, Promise<DoorsApi>>();
function apiOf(lane: DoorLane, c: DoorCase): Promise<DoorsApi> {
  const unknownFields = c.settings?.api?.unknownFields;
  const key = `${lane}/${unknownFields ?? "default"}`;
  let api = started.get(key);
  if (api === undefined) started.set(key, api = loadDoorsModel(unknownFields).then((root) => startDoorsApi(root, lane)));
  return api;
}
afterAll(async () => { for (const api of started.values()) await (await api.catch(() => undefined))?.close(); });

const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/** A null member may be written or left out, and `$any` takes whatever is there. */
function normal(value: unknown, expected: unknown): unknown {
  if (expected === "$any" && value !== undefined && value !== null) return "$any";
  if (Array.isArray(value)) return value.map((v, i) => normal(v, Array.isArray(expected) ? expected[i] : undefined));
  if (!isRow(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null)
    .map(([k, v]) => [k, normal(v, isRow(expected) ? expected[k] : undefined)]));
}

function check(where: string, request: DoorRequest, status: number, text: string): void {
  expect(status, `${where}: ${text}`).toBe(request.status);
  if (request.text !== undefined) expect(text.replaceAll("\r\n", "\n"), where).toBe(request.text.replaceAll("\r\n", "\n"));
  for (const part of request.textHas ?? []) expect(text, where).toContain(part);
  if (request.text !== undefined || request.textHas !== undefined || text === "") return;
  let body: unknown = JSON.parse(text);
  if (request.anyOrder !== undefined) {
    const key = request.anyOrder;
    body = [...(body as Row[])].sort((a, b) => Number(a[key]) - Number(b[key]));
  }
  if (request.reply !== undefined) {
    const got = normal(body, request.reply);
    if (request.partial) expect(got, where).toMatchObject(request.reply as Row);
    else expect(got, where).toEqual(request.reply);
  }
  for (const [member, value] of Object.entries(request.notReply ?? {})) expect((body as Row)[member], where).not.toEqual(value);
  if (request.absent !== undefined) {
    for (const row of [body].flat()) expect(Object.keys(row as Row).filter((k) => request.absent!.includes(k)), where).toEqual([]);
  }
  request.absentPerRow?.forEach((absent, i) => {
    expect(Object.keys((body as Row[])[i] ?? {}).filter((k) => absent.includes(k)), `${where} row ${i}`).toEqual([]);
  });
  if (request.ids !== undefined) expect((body as Row[]).map((r) => r[request.ids![0]]), where).toEqual([...request.ids[1]]);
  if (request.envelope !== undefined) {
    const { rows, total } = body as { rows: Row[]; total?: number };
    expect(rows.map((r) => r[request.envelope!.ids[0]]), where).toEqual([...request.envelope.ids[1]]);
    if (request.envelope.total !== undefined) expect(total, where).toBe(request.envelope.total);
  }
  if (request.paths !== undefined) {
    const { error, issues } = body as { error: string; issues: { path: unknown[] }[] };
    expect(error, where).toBe("validation");
    for (const path of request.paths) expect(issues.map((i) => i.path), where).toContainEqual([...path]);
  }
}

async function run(api: DoorsApi, lane: DoorLane, c: DoorCase): Promise<void> {
  api.reset();
  let next = "";
  for (const request of c.requests ?? []) {
    if (NOT_MOUNTED[lane].some((n) => n.path.test(request.path))) continue;
    const sent = { ...request, path: request.path.replace("$next", encodeURIComponent(next)) };
    const where = `${lane} ${c.name}: ${sent.method} ${sent.path}`;
    const { status, text } = await api.send(sent);
    check(where, request, status, text);
    if (request.keepNext) next = String((JSON.parse(text) as Row)["next"]);
    if (request.stored !== undefined) {
      expect(api.storedRow(request.stored.object, request.stored.row["id"]), `${where} stored`).toEqual(request.stored.row);
    }
    if (request.received !== undefined) expect(normal(api.received[request.received.operation], undefined), where).toEqual(request.received.input);
  }
}

for (const lane of DOOR_LANES) describe(`JSON-name doors: ${lane}`, () => {
  for (const c of casesOf(lane)) test(c.name, async () => {
    await run(await apiOf(lane, c), lane, c);
    proofs.get(c.name)!();
  });

  test("every route that exists is called by a case", async () => {
    const api = await apiOf(lane, HTTP[0]!);
    expect(api.routes.length).toBeGreaterThan(0);
    for (const c of casesOf(lane)) if (c.settings === undefined) for (const r of c.requests ?? []) await api.send(r);
    const uncalled: string[] = [];
    for (const r of api.uncalled()) {
      // A verb the object refuses reads no body and answers no row: it has no door.
      const { status } = await api.send({ method: r.method, path: r.path.replace(/:\w+/g, "1"), body: {}, status: 405 });
      if (status !== 405) uncalled.push(`${r.method} ${r.path}`);
    }
    expect(uncalled).toEqual([]);
  });
});
