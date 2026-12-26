// volumeMounts: the one answer every deploy pack mounts from.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { ERR_NAMES_CLASH, VolumeMountError, estateTargets, namesFindings, nodeAddress, provider, volumeMounts } from "../src/index.js";

const scratch = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-delivery-volumes-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const MODEL = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction:
        name: EU
        countries: [NL]
        children: [{ location.region: { name: West } }]
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - resource.volume: { name: uploads }
          - resource.volume: { name: roadGraph }
          - role.group:
              name: writers
              children: [{ grant.volume: { resource: uploads, access: readWrite } }]
          - role.service:
              name: web
              memberOf: [writers]
              children:
                - grant.volume: { resource: uploads, access: read }
                - grant.volume: { resource: roadGraph, access: read }
          - role.service:
              name: sweep
              children: [{ grant.volume: { resource: uploads, access: read } }]
          - app.service: { name: web, runsAs: web }
          - app.job: { name: sweep, runsAs: sweep, schedule: "0 1 * * *" }
          - app.service: { name: idle }
    - deployment.system: { name: shop, system: Shop, environment: Production, locations: [EU.West] }
`;

async function load(yaml = MODEL): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, provider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "shop.yaml", format: "yaml" })]);
  expect(res.errors.map((e) => e.message)).toEqual([]);
  return res.root;
}

let n = 0;
async function settings(more: Record<string, unknown> = {}): Promise<Settings> {
  const file = join(scratch, `settings-${n++}.json`);
  await writeFile(
    file,
    JSON.stringify({
      targets: { host: { platform: "docker", country: "NL" } },
      platforms: { docker: { emitter: "compose" } },
      placement: [{ location: "EU.West", target: "host" }],
      secrets: { stores: { env: { product: "env-file" } }, generated: { docker: "env" }, adopted: "env" },
      ...more,
    }),
  );
  return loadSettingsFile(file);
}

const mountsOf = (root: MetaRoot, s: Settings, app: string) => {
  const at = estateTargets(root, s).apps.find((a) => nodeAddress(a.app) === `acme::Shop.${app}`)!;
  return volumeMounts(at, s).map((m) => [m.resource.name, m.readOnly, m.containerPath]);
};

test("each volume in order of name, at its default path; the widest access wins", async () => {
  const root = await load();
  const s = await settings();
  expect(mountsOf(root, s, "web")).toEqual([
    ["roadGraph", true, "/mnt/road-graph"],
    ["uploads", false, "/mnt/uploads"],
  ]);
  expect(mountsOf(root, s, "sweep")).toEqual([["uploads", true, "/mnt/uploads"]]);
  expect(mountsOf(root, s, "idle")).toEqual([]);
});

test("mountPath overrides the path, for every app that has the volume", async () => {
  const root = await load();
  const s = await settings({ resources: { "acme::Shop.uploads": { mountPath: "/var/lib/shop" } } });
  expect(mountsOf(root, s, "web")).toContainEqual(["uploads", false, "/var/lib/shop"]);
  expect(mountsOf(root, s, "sweep")).toEqual([["uploads", true, "/var/lib/shop"]]);
});

test("a path that cannot be used stops the caller", async () => {
  const root = await load();
  for (const mountPath of ["data", "/", "/data/", "/.", "//data", "/data/.", "/a/../b", "/a b", "/a,b", "/a:ro", 7]) {
    const s = await settings({ resources: { "acme::Shop.uploads": { mountPath } } });
    expect(() => mountsOf(root, s, "sweep")).toThrow(VolumeMountError);
  }
});

test("a volume's variable that another grant gives is refused", async () => {
  // Volume `uploads` and volume `Uploads` are two resources whose variable is one: UPLOADS_PATH.
  const root = await load(
    MODEL.replace("- resource.volume: { name: roadGraph }", "- resource.volume: { name: Uploads }").replace("resource: roadGraph", "resource: Uploads"),
  );
  const found = namesFindings(root);
  expect(found.map((f) => f.code)).toEqual([ERR_NAMES_CLASH]);
  expect(found[0]!.message).toContain('variable "UPLOADS_PATH"');
});
