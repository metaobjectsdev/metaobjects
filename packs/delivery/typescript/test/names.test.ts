// The names contract over the Quillhaven estate (packs/delivery/fixtures/quillhaven/, the fixture
// README is the contract): what an app reads, derived from the model alone.
//
//   1. expected/names.json and expected/addresses.md are what deliveryNames writes for the
//      unchanged estate with no settings file.
//   2. Setup invariance: under each of setups A, B and C, names.json is byte-identical to
//      expected/names.json; only addresses.md's settings column differs, pinned per setup in
//      setups/<setup>/addresses.md.
//   3. Two things the model names differently that would be given one name are refused, each
//      clash named.
//
// UPDATE_ESTATE_CONFORMANCE=1 rewrites the expected files instead of comparing (a file whose
// bytes would not change is left alone). Review the diff: it is the contract.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSettingsFile } from "@metaobjectsdev/sdk";
import { ERR_NAMES_CLASH, NamesError, deliveryNames, namesContract } from "../src/index.js";
import { ESTATE_CORPUS, estateFiles, loadEstate, type EstateFile } from "./estate.js";

const UPDATE = process.env.UPDATE_ESTATE_CONFORMANCE === "1";
const NAMES_JSON = join(ESTATE_CORPUS, "expected", "names.json");
const ADDRESSES_MD = join(ESTATE_CORPUS, "expected", "addresses.md");
const SETUPS = ["a", "b", "c"] as const;

/** Compares `text` with the file, or (UPDATE) writes it when its bytes differ. */
function pinned(file: string, text: string): void {
  if (UPDATE) {
    if (!existsSync(file) || readFileSync(file, "utf8") !== text) writeFileSync(file, text);
    return;
  }
  expect(text).toBe(readFileSync(file, "utf8"));
}

const { root } = await loadEstate(estateFiles());

describe("names contract: the Quillhaven estate", () => {
  test("the estate loads", () => {
    expect(root).toBeDefined();
  });

  test("expected/names.json and expected/addresses.md, with no settings file", () => {
    const out = deliveryNames(root!);
    pinned(NAMES_JSON, out.names);
    pinned(ADDRESSES_MD, out.addresses);
  });

  for (const setup of SETUPS) {
    test(`setup ${setup}: names.json byte-identical, addresses.md pinned`, async () => {
      const settings = await loadSettingsFile(join(ESTATE_CORPUS, "setups", setup, "settings.json"));
      const out = deliveryNames(root!, settings);
      expect(out.names).toBe(readFileSync(NAMES_JSON, "utf8"));
      pinned(join(ESTATE_CORPUS, "setups", setup, "addresses.md"), out.addresses);
    });
  }

  test("every API an app calls has an address variable and a credential variable", () => {
    const contract = namesContract(root!);
    for (const s of contract.systems) {
      for (const a of s.apps) {
        const apis = new Set(a.variables.filter((v) => v.output === "address").map((v) => v.of));
        for (const api of apis) {
          const cred = a.variables.find((v) => v.of === api && v.output === "credential");
          expect(cred?.secret).toBe(true);
          expect(cred?.key).toBeDefined();
        }
      }
    }
    // Ledger's paymentsSync presents the key Larkspur issued, under the name derived from the credential its grant links.
    const sync = contract.systems.flatMap((s) => s.apps).find((a) => a.app === "quillhaven::ledger::Ledger.paymentsSync")!;
    expect(sync.variables.find((v) => v.name === "PAYMENTS_API_CREDENTIAL")).toMatchObject({ key: "LEDGER_LARKSPUR_API_KEY", keySource: "adopted" });
    expect(sync.variables.find((v) => v.name === "PAYMENTS_API_ADDRESS")).toMatchObject({ of: "larkspur::pay::PaymentsApi", output: "address" });
  });

  test("overrides setup: names.json stays byte-identical even with per-environment bucket names and an existing database", async () => {
    const settings = await loadSettingsFile(join(ESTATE_CORPUS, "setups", "overrides", "settings.json"));
    const out = deliveryNames(root!, settings);
    expect(out.names).toBe(readFileSync(NAMES_JSON, "utf8"));
  });

  test("consumer groups are derived per app (<system>.<app>), so two apps sharing one role never share a group", async () => {
    const anchor = "          - app.service:\n              name: indexer\n              runsAs: indexer\n";
    const files = estateFiles().map((f) => {
      if (!f.id.endsWith("meta.parcels.yaml")) return f;
      expect(f.yaml).toContain(anchor);
      return {
        ...f,
        yaml: f.yaml.replace(
          anchor,
          `${anchor}\n          - app.service:\n              name: analyticsIndexer\n              runsAs: indexer\n`,
        ),
      };
    });
    const { root: r, errors } = await loadEstate(files);
    expect(errors).toEqual([]);
    const contract = namesContract(r!);
    const parcels = contract.systems.find((s) => s.system === "quillhaven::parcels::Parcels")!;
    const events = parcels.resources.find((x) => x.resource === "quillhaven::parcels::Parcels.events")!;
    expect(events.consumerGroups).toEqual([
      "ledger.api",
      "ledger.delivery-billing",
      "parcels.analytics-indexer",
      "parcels.indexer",
      "parcels.tidewell-feeds",
    ]);
    const idx = parcels.apps.find((a) => a.app === "quillhaven::parcels::Parcels.indexer")!;
    const ana = parcels.apps.find((a) => a.app === "quillhaven::parcels::Parcels.analyticsIndexer")!;
    expect(idx.variables.find((v) => v.name === "EVENTS_GROUP")?.value).toBe("parcels.indexer");
    expect(ana.variables.find((v) => v.name === "EVENTS_GROUP")?.value).toBe("parcels.analytics-indexer");
  });

  test("no secret variable carries a value", () => {
    for (const a of namesContract(root!).systems.flatMap((s) => s.apps)) {
      for (const v of a.variables.filter((x) => x.secret === true)) expect(v.value).toBeUndefined();
    }
  });

  test("a store grant with @credential leaves names.json byte-identical", async () => {
    const credAnchor = "          - role.service:\n              name: api\n";
    const grantAnchor =
      "                - grant.rdb:\n                    resource: db\n                    access: readWrite\n";
    const files = estateFiles().map((f) => {
      if (!f.id.endsWith("meta.rates.yaml")) return f;
      expect(f.yaml).toContain(credAnchor);
      expect(f.yaml).toContain(grantAnchor);
      return {
        ...f,
        yaml: f.yaml
          .replace(
            credAnchor,
            "          - credential.secret:\n              name: archiveDbKey\n\n" + credAnchor,
          )
          .replace(grantAnchor, `${grantAnchor}                    credential: archiveDbKey\n`),
      };
    });
    const { root: r, errors } = await loadEstate(files);
    expect(errors).toEqual([]);
    expect(deliveryNames(r!).names).toBe(readFileSync(NAMES_JSON, "utf8"));
  });
});

describe("names contract: clashes", () => {
  /** The estate with one more Parcels role, inserted before `indexer`. */
  function withRole(name: string): EstateFile[] {
    const anchor = "          - role.service:\n              name: indexer\n";
    return estateFiles().map((f) => {
      if (!f.id.endsWith("meta.parcels.yaml")) return f;
      expect(f.yaml).toContain(anchor);
      return { ...f, yaml: f.yaml.replace(anchor, `          - role.service:\n              name: ${name}\n\n${anchor}`) };
    });
  }

  test("two roles given one name are refused, both named", async () => {
    const { root: r, errors } = await loadEstate(withRole("label_worker"));
    expect(errors).toEqual([]);
    let err: unknown;
    try {
      namesContract(r!);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(NamesError);
    const e = err as NamesError;
    expect(e.code).toBe(ERR_NAMES_CLASH);
    expect(e.clashes).toEqual([
      'role "parcels_label_worker": quillhaven::parcels::Parcels.labelWorker and quillhaven::parcels::Parcels.label_worker',
    ]);
  });

  test("two logins given one key-store key are refused, both named", async () => {
    const anchor = "          - role.service:\n              name: indexer\n";
    const files = withRole("label").map((f) => {
      if (!f.id.endsWith("meta.parcels.yaml")) return f;
      const yaml = f.yaml
        .replace(
          "          - role.service:\n              name: label\n",
          [
            "          - resource.rdb:",
            "              name: workerDb",
            "",
            "          - role.service:",
            "              name: label",
            "              children:",
            "",
            "                - grant.rdb:",
            "                    resource: workerDb",
            "                    access: readWrite",
            "",
            "          - app.service:",
            "              name: label",
            "              runsAs: label",
            "",
          ].join("\n"),
        )
        .replace(
          "                - grant.api:\n                    api: corvid::wayfinder::RouteApi\n",
          "                - grant.api:\n                    api: corvid::wayfinder::RouteApi\n\n                - grant.rdb:\n                    resource: db\n                    access: read\n",
        );
      expect(yaml).toContain(anchor);
      return { ...f, yaml };
    });
    const { root: r, errors } = await loadEstate(files);
    expect(errors).toEqual([]);
    let err: unknown;
    try {
      namesContract(r!);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(NamesError);
    expect((err as NamesError).clashes).toEqual([
      'key "PARCELS_LABEL_WORKER_DB_PASSWORD": quillhaven::parcels::Parcels.label password of quillhaven::parcels::Parcels.workerDb' +
        " and quillhaven::parcels::Parcels.labelWorker password of quillhaven::parcels::Parcels.db",
    ]);
  });

  test("a role with a name of its own is not a clash", async () => {
    const { root: r } = await loadEstate(withRole("auditor"));
    expect(() => namesContract(r!)).not.toThrow();
  });
});
