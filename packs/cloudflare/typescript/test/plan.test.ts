// What the plan refuses, all at once, and what it reads from where.
import { describe, expect, test } from "bun:test";
import { CloudflareError, cloudflareFiles, cloudflareSites, cloudflareTree } from "../src/index.js";
import { load, settingsFrom, settingsOf, yamlOf, type Estate } from "./estates.js";

type Json = Record<string, any>;

/** The estate's settings, changed by `edit`. */
async function edited(estate: Estate, edit: (s: Json) => void) {
  const s = JSON.parse(settingsOf(estate)) as Json;
  edit(s);
  return settingsFrom(JSON.stringify(s));
}

async function problems(estate: Estate, edit: (s: Json) => void, yaml: string = yamlOf(estate)): Promise<string[]> {
  try {
    cloudflareSites(await load(estate, yaml), await edited(estate, edit));
  } catch (e) {
    if (e instanceof CloudflareError) return e.problems.map((p) => `${p.code}: ${p.message}`);
    throw e;
  }
  return [];
}

describe("the settings Cloudflare would refuse are reported together", () => {
  test("the target's account and token", async () => {
    const found = await problems("quizbowl", (s) => {
      s.targets.quiz.accountId = "not-an-account";
      s.targets.quiz.token = "has space";
    });
    expect(found).toEqual([
      'ERR_CLOUDFLARE_SETTING: targets.quiz.accountId is "not-an-account": give the Cloudflare account\'s id, 32 hex digits',
      'ERR_CLOUDFLARE_SETTING: targets.quiz.token is "has space": give the key the deploy token is kept under, a name a shell can read (letters, digits and _)',
    ]);
  });

  test("a deploy token under a name the scripts use themselves", async () => {
    const found = await problems("quizbowl", (s) => {
      for (const store of Object.values<Json>(s.secrets.stores)) delete store.reader;
      s.targets.quiz.token = "TOKEN";
    });
    expect(found).toEqual(['ERR_CLOUDFLARE_SETTING: targets.quiz.token is "TOKEN", a name the generated scripts use themselves: keep the deploy token under another one']);
  });

  test("a deploy token in a store of another product is read from the environment, and not beside keys-axi", async () => {
    const bao = { product: "openbao", address: "https://bao.example.com" };
    expect(await problems("quizbowl", (s) => { for (const name of Object.keys(s.secrets.stores)) s.secrets.stores[name] = bao; })).toEqual([]);
    expect(await problems("quizbowl", (s) => { s.secrets.stores.production = bao; })).toEqual([
      'ERR_CLOUDFLARE_SETTING: app.service Quiz.site: the same scripts read stores production and staging, and only one of them has "reader": "keys-axi": give both the same reader',
    ]);
    expect(await problems("quizbowl", (s) => { s.secrets.stores.production = { ...bao, reader: "keys-axi" }; })).toContain(
      'ERR_CLOUDFLARE_SETTING: secrets.stores.production.reader is "keys-axi", which reads an infisical store, and production is a openbao store: leave it out',
    );
  });

  test("a Worker with no compatibility date, a date in another form, and a value of the wrong kind", async () => {
    const found = await problems("quizbowl", (s) => {
      delete s.environments.Production.apps["quizbowl::Quiz.site"].compatibilityDate;
      s.environments.Staging.apps["quizbowl::Quiz.site"].compatibilityDate = "30/12/2024";
      s.environments.Staging.apps["quizbowl::Quiz.site"].notFound = "404";
    });
    expect(found).toEqual([
      "ERR_CLOUDFLARE_SETTING: environments.Production.apps.quizbowl::Quiz.site.compatibilityDate is not set: a Worker is deployed against a compatibility date (YYYY-MM-DD)",
      'ERR_CLOUDFLARE_SETTING: environments.Staging.apps.quizbowl::Quiz.site.compatibilityDate is "30/12/2024": give a date as YYYY-MM-DD',
      'ERR_CLOUDFLARE_SETTING: environments.Staging.apps.quizbowl::Quiz.site.notFound is "404": give "single-page-application", "404-page" or "none"',
    ]);
  });

  test("two environments that would deploy one Worker", async () => {
    const found = await problems("quizbowl", (s) => {
      s.environments.Staging.apps["quizbowl::Quiz.site"].name = "quiz";
    });
    expect(found).toEqual(['ERR_CLOUDFLARE_NAME_CLASH: environments Production and Staging of app.service Quiz.site would both deploy Worker "quiz": set name in one of them']);
  });

  const SECOND_TARGET = "00000000000000000000000000000002";
  const withSweepOnSecondTarget = (accountId: string) => async () => {
    const yaml = yamlOf("waypost")
      .replace("          - location.region:\n              name: Edge\n", "          - location.region:\n              name: Edge\n          - location.region:\n              name: Edge2\n")
      .replace(
        "    - deployment.system:\n        name: trips-production\n        system: Trips\n        environment: Production\n        locations:\n          - Anywhere.Edge\n",
        "    - deployment.app:\n        name: api-production\n        app: Trips.api\n        environment: Production\n        locations:\n          - Anywhere.Edge\n\n    - deployment.app:\n        name: sweep-production\n        app: Trips.sweep\n        environment: Production\n        locations:\n          - Anywhere.Edge2\n",
      );
    const edit = (s: Json) => {
      s.targets.edge2 = { ...s.targets.edge, accountId };
      s.placement.push({ location: "Anywhere.Edge2", target: "edge2" });
      s.environments.Production.apps["waypost::Trips.sweep"] = { name: "trips", main: "dist/sweep.js", compatibilityDate: "2026-07-01" };
    };
    return { yaml, edit };
  };

  test("a job and a service that share a Worker name on different targets of one account are refused, not dropped", async () => {
    const { yaml, edit } = await withSweepOnSecondTarget("fedcba9876543210fedcba9876543210")();
    const found = await problems("waypost", edit, yaml);
    expect(found).toEqual([
      'ERR_CLOUDFLARE_NAME_CLASH: app.service Trips.api in Production and app.job Trips.sweep in Production would both be Worker "trips" on account fedcba9876543210fedcba9876543210: give one of them a name of its own, or a target on another account',
    ]);
  });

  test("the same Worker name on targets of two accounts is two Workers", async () => {
    const { yaml, edit } = await withSweepOnSecondTarget("fedcba9876543210fedcba9876543211")();
    expect(await problems("waypost", edit, yaml)).toEqual([]);
    const sites = cloudflareSites(await load("waypost", yaml), await edited("waypost", edit));
    expect(sites.map((s) => s.slug).sort()).toEqual(["docs-site", "help-site", "trips-api", "trips-sweep"]);
  });

  test("apps of two sites in two environments that would be one Pages project are refused", async () => {
    const found = await problems("waypost", (s) => {
      s.environments.Production.apps["waypost::Help.site"].name = "shared";
      s.environments.Staging.apps["waypost::Docs.site"].name = "shared";
    });
    expect(found).toEqual([
      'ERR_CLOUDFLARE_NAME_CLASH: app.client Help.site in Production and app.client Docs.site in Staging would both be Pages project "shared" on account fedcba9876543210fedcba9876543210: give one of them a name of its own, or a target on another account',
    ]);
  });

  test("a variable that is the name of a binding is refused", async () => {
    const found = await problems("waypost", (s) => {
      s.environments.Production.variables["waypost::Trips.api"].PHOTOS = "x";
    });
    expect(found).toEqual(["ERR_CLOUDFLARE_NAME_CLASH: Worker `trips` would have PHOTOS more than once in Production: the binding of resource.objectStore Trips.photos, the variable from environments.Production.variables.waypost::Trips.api.PHOTOS"]);
  });

  test("an assets binding that is the name of a resource binding is refused", async () => {
    const found = await problems("quizbowl", (s) => {
      s.environments.Production.apps["quizbowl::Quiz.site"].assetsBinding = "RATE_LIMIT";
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toStartWith("ERR_CLOUDFLARE_NAME_CLASH: Worker `quiz` would have RATE_LIMIT more than once in Production: the binding of resource.keyValue Quiz.rateLimit");
    expect(found[0]).toContain("the assets binding (assetsBinding)");
  });

  test("a queue a Worker only consumes has no binding, and the Worker is told its messages arrive in queue()", async () => {
    const settings = await edited("waypost", (s) => {
      s.environments.Production.apps["waypost::Trips.sweep"] = { name: "trips-sweep", main: "dist/sweep.js", compatibilityDate: "2026-07-01" };
    });
    const files = cloudflareTree(await load("waypost"), settings, "ab".repeat(32));
    const unexpressed = files.find((f) => f.path === "deploy/cloudflare/unexpressed.md")!.content;
    expect(unexpressed).toContain("Worker `trips-sweep` consumes EVENTS through its queue consumer, not by address");
    expect(unexpressed).toContain("there is no `env.EVENTS` binding");
    expect(unexpressed).not.toContain("Worker `trips-sweep` reaches EVENTS through its binding");
  });

  test("a Pages project with no branch", async () => {
    const found = await problems("waypost", (s) => {
      delete s.environments.Staging.apps["waypost::Docs.site"].branch;
    });
    expect(found).toEqual([
      "ERR_CLOUDFLARE_SETTING: environments.Staging.apps.waypost::Docs.site.branch is not set: a Pages deployment names its branch, the project's production branch for Staging being any other, or wrangler takes the checkout's",
    ]);
  });

  test("a schedule a Cron Trigger cannot keep", async () => {
    const found = await problems("waypost", () => {}, yamlOf("waypost").replace('schedule: "0 4 * * 1-5"', 'schedule: "@reboot"'));
    expect(found).toHaveLength(1);
    expect(found[0]).toStartWith('ERR_CLOUDFLARE_SCHEDULE: app.job Trips.sweep: Cloudflare cannot keep @schedule "@reboot": ');
  });
});

describe("where the plan reads each fact", () => {
  test("a job with a Worker name of its own is a Worker of its own", async () => {
    const settings = await edited("waypost", (s) => {
      s.environments.Production.apps["waypost::Trips.sweep"] = { name: "trips-sweep", main: "dist/sweep.js", compatibilityDate: "2026-07-01" };
    });
    const sites = cloudflareSites(await load("waypost"), settings);
    const sweep = sites.find((s) => s.slug === "trips-sweep")!;
    expect(sweep.environments[0]!.crons.map((c) => c.schedule)).toEqual(["0 4 * * MON,TUE,WED,THU,FRI"]);
    expect(sites.find((s) => s.slug === "trips-api")!.environments[0]!.crons).toEqual([]);
  });

  test("a resource kept in no Cloudflare product is not bound, and the Worker is told so", async () => {
    const settings = await edited("quizbowl", (s) => {
      s.resourceDefaults.cloudflare.keyValue = { product: "valkey" };
    });
    const files = cloudflareTree(await load("quizbowl"), settings, "ab".repeat(32));
    const unexpressed = files.find((f) => f.path === "deploy/cloudflare/unexpressed.md")!.content;
    expect(unexpressed).toContain("resource.keyValue Quiz.rateLimit is not bound to Worker `quiz`: the settings keep it in valkey, which a Worker has no binding for.");
    expect(unexpressed).toContain("`RATE_LIMIT_HOST` (the host of Quiz.rateLimit)");
    expect(files.find((f) => f.path === "deploy/cloudflare/quiz-site/wrangler.jsonc")!.content).toContain('// no KV binding\n  "kv_namespaces": [],');
  });

  test("a job folded into a service's Worker under another role, reading one name with another value, is refused", async () => {
    const found = await problems("waypost", (s) => {
      s.resourceDefaults.cloudflare.queue = { product: "rabbitmq" };
    });
    expect(found).toContain(
      "ERR_CLOUDFLARE_NAME_CLASH: app.service Trips.api and app.job Trips.sweep are one Worker, `trips`, and read variable EVENTS_PASSWORD with different values in Production: give the job a Worker of its own (its own name setting), or both apps the same role",
    );
  });

  test("workerFirst true runs the Worker before every asset", async () => {
    const settings = await edited("quizbowl", (s) => {
      s.environments.Production.apps["quizbowl::Quiz.site"].workerFirst = true;
    });
    const files = cloudflareTree(await load("quizbowl"), settings, "ab".repeat(32));
    const file = files.find((f) => f.path === "deploy/cloudflare/quiz-site/wrangler.jsonc")!.content;
    expect(file).toContain('"run_worker_first": true');
    expect(file).toContain('"run_worker_first": ["/api/*", "/c/*"]');
  });

  test("an ID the settings do not give is made by wrangler on the first deploy, and the file says so", async () => {
    const settings = await edited("quizbowl", (s) => {
      delete s.environments.Staging.provisions["quiz-rate-limit-staging"];
    });
    const sites = cloudflareSites(await load("quizbowl"), settings);
    const staging = sites[0]!.environments.find((e) => e.name === "staging")!;
    expect(staging.bindings.find((b) => b.binding === "RATE_LIMIT")).toEqual({ kind: "kv", binding: "RATE_LIMIT", from: "resource.keyValue Quiz.rateLimit, provision quiz-rate-limit-staging", of: "quizbowl::Quiz.rateLimit" });
    expect(staging.facts.some((f) => f.startsWith("resource.keyValue Quiz.rateLimit has no namespaceId in the settings: wrangler makes the KV namespace on the first deploy"))).toBe(true);
  });
});

describe("Access applications, from a service that is not public and has a host name", () => {
  const accessFacts = async (yaml: string, edit: (s: Json) => void = () => {}): Promise<string[]> => {
    const sites = cloudflareSites(await load("gatehouse", yaml), await edited("gatehouse", edit));
    return sites.flatMap((s) => s.environments.flatMap((e) => e.facts)).filter((f) => f.includes("Access"));
  };

  test("a service the model keeps to its callers, on a host, needs one; workers.dev needs its own", async () => {
    const found = await accessFacts(yamlOf("gatehouse"));
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("add a self-hosted application for desk.example.com");
    expect(found[0]).toContain("role.group Desk.staff, through grant.api DeskApi");
    expect(found[1]).toContain("also answers on its workers.dev name");
  });

  test("a public service, or one with no host name and workers.dev off, needs none", async () => {
    const publicYaml = yamlOf("gatehouse").replace("          - app.service:\n              name: admin\n", "          - app.service:\n              name: admin\n              public: true\n");
    expect(publicYaml).not.toBe(yamlOf("gatehouse"));
    expect(await accessFacts(publicYaml)).toEqual([]);
    expect(
      await accessFacts(yamlOf("gatehouse"), (s) => {
        delete s.environments.Production.hosts["gatehouse::Desk.admin"];
        s.environments.Production.apps["gatehouse::Desk.admin"].workersDev = false;
      }),
    ).toEqual([]);
  });
});

describe("existing resources, physical names, backups and settingsKeys", () => {
  test("two environments get two R2 bucket names via resources.<res>.name, and existing D1 requires databaseId", async () => {
    const settings = await edited("waypost", (s) => {
      s.environments.Production.resources = { "waypost::Trips.photos": { name: "waypost-prod-photos", provision: "existing" } };
      s.environments.Staging.apps["waypost::Trips.api"] = { name: "trips-staging", main: "dist/worker.js", compatibilityDate: "2026-07-01" };
      s.environments.Staging.resources = { "waypost::Trips.photos": { name: "waypost-staging-photos" } };
    });
    const sites = cloudflareSites(await load("waypost"), settings);
    const trips = sites.find((s) => s.slug === "trips-api")!;
    const prod = trips.environments.find((e) => e.name === "production")!;
    expect(prod.bindings.find((b) => b.kind === "r2")).toMatchObject({ bucket: "waypost-prod-photos" });
    expect(prod.facts.some((f) => f.includes('provision: "existing"'))).toBe(true);

    // Existing D1 without databaseId is refused so wrangler cannot silently create a new database.
    const missingId = await problems("quizbowl", (s) => {
      delete s.environments.Staging.provisions["quiz-db-staging"].databaseId;
      s.environments.Staging.provisions["quiz-db-staging"].provision = "existing";
    });
    expect(missingId.some((m) => m.includes("ERR_CLOUDFLARE_SETTING") && m.includes('provision: "existing"') && m.includes("databaseId"))).toBe(true);

    // Existing D1 with databaseId binds cleanly and notes it is existing.
    const existingD1 = await edited("quizbowl", (s) => {
      s.environments.Production.provisions["quiz-db-production"].provision = "existing";
      s.environments.Production.provisions["quiz-db-production"].name = "quiz-prod-existing";
      s.environments.Production.provisions["quiz-db-production"].backupDays = 14;
    });
    const qSites = cloudflareSites(await load("quizbowl"), existingD1);
    const qProd = qSites[0]!.environments.find((e) => e.name === "production")!;
    expect(qProd.bindings.find((b) => b.kind === "d1")).toMatchObject({ databaseName: "quiz-prod-existing" });
    expect(qProd.facts.some((f) => f.includes('provision: "existing"'))).toBe(true);
    expect(qProd.facts.some((f) => f.includes("`backupDays` 14"))).toBe(true);
  });

  test("cloudflareFiles declares its settingsKeys", () => {
    const keys = cloudflareFiles().settingsKeys;
    expect(keys?.emitter).toBe("wrangler");
    expect(keys?.target).toContain("accountId");
    expect(keys?.app).toContain("compatibilityDate");
    expect(keys?.resource).toContain("provision");
    expect(keys?.resource).toContain("name");
  });

  test("app @settings reaches Workers and Pages per environment, with secrets in secrets.required/sync-secrets.sh and @phase: build notes", async () => {
    const { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
    const { configProvider } = await import("@metaobjectsdev/pack-config");
    const { provider: deliveryProvider } = await import("@metaobjectsdev/pack-delivery");
    const { provider: cloudflareProvider } = await import("../src/index.js");

    const yaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction: { name: Anywhere, countries: [US], children: [ { location.region: { name: Edge } } ] }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - environment.stage: { name: Staging, owner: Acme, purpose: staging }
    - object.settings:
        name: AppCfg
        children:
          - field.string: { name: tenantId, required: true }
          - field.string: { name: apiKey, required: true, secret: true }
          - field.string: { name: buildTag, phase: build, default: dev }
          - field.string: { name: npmToken, phase: build, secret: true }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - app.service:
              name: api
              settings: [AppCfg]
          - app.client:
              name: web
              shell: browser
              settings: [AppCfg]
              children:
                - build.static: { name: b, directory: dist, command: "npm run build" }
    - deployment.system: { name: shop-prod, system: Shop, environment: Production, locations: [Anywhere.Edge] }
    - deployment.system: { name: shop-stg, system: Shop, environment: Staging, locations: [Anywhere.Edge] }
`;
    const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider, cloudflareProvider]);
    const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.yaml", format: "yaml" })]);
    expect(res.errors).toEqual([]);

    const settings = await settingsFrom(
      JSON.stringify({
        platforms: { cf: { emitter: "wrangler" } },
        targets: { edge: { platform: "cf", country: "US", accountId: "0123456789abcdef0123456789abcdef", token: "CF_TOKEN" } },
        placement: [{ location: "Anywhere.Edge", target: "edge" }],
        secrets: { stores: { inf: { product: "infisical", project: "shop" } }, generated: { cf: "inf" }, adopted: "inf", default: "inf" },
        environments: {
          Production: {
            apps: {
              "acme::Shop.api": { name: "shop-api", main: "src/index.ts", compatibilityDate: "2026-07-01" },
              "acme::Shop.web": { name: "shop-web", branch: "main" },
            },
            settings: { "acme::AppCfg.tenantId": "prod-tenant", "acme::AppCfg.buildTag": "prod-build" },
          },
          Staging: {
            apps: {
              "acme::Shop.api": { name: "shop-api-stg", main: "src/index.ts", compatibilityDate: "2026-07-01" },
              "acme::Shop.web": { name: "shop-web", branch: "staging" },
            },
            settings: { "acme::AppCfg.tenantId": "stg-tenant" },
          },
        },
      }),
    );
    const files = new Map(cloudflareTree(res.root, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
    const wrangler = files.get("deploy/cf/shop-api/wrangler.jsonc")!;
    expect(wrangler).toContain('"APP_CFG_TENANT_ID": "prod-tenant"');
    expect(wrangler).toContain('"APP_CFG_TENANT_ID": "stg-tenant"');
    expect(wrangler).toContain('"APP_CFG_API_KEY"');
    expect(wrangler).not.toContain("APP_CFG_BUILD_TAG");
    const syncApi = files.get("deploy/cf/shop-api/sync-secrets.sh")!;
    expect(syncApi).toContain("APP_CFG_API_KEY");
    const deployWeb = files.get("deploy/cf/shop-web/deploy.sh")!;
    expect(deployWeb).toContain("export APP_CFG_TENANT_ID=prod-tenant");
    expect(deployWeb).toContain("export APP_CFG_TENANT_ID=stg-tenant");
    expect(deployWeb).toContain("export APP_CFG_BUILD_TAG=prod-build");
    expect(deployWeb).toContain("export APP_CFG_BUILD_TAG=dev");
    const unexpressed = files.get("deploy/cf/unexpressed.md")!;
    expect(unexpressed).toContain("Wrangler vars and secrets are runtime bindings, not build-time variables");
    expect(unexpressed).toContain("`APP_CFG_NPM_TOKEN` (@phase: build): deploy.sh does not export secrets for the build");
  });
});

describe("job triggers and healthCommand", () => {
  test("a job with grant.queue consume and no @onMessages is refused with ERR_CLOUDFLARE_TRIGGER naming the job, queue and line to add", async () => {
    const withoutTrigger = yamlOf("waypost").replace("              onMessages:\n                - events\n", "");
    expect(withoutTrigger).not.toBe(yamlOf("waypost"));
    const settings = await edited("waypost", () => {});
    let err: unknown;
    try {
      cloudflareSites(await load("waypost", withoutTrigger), settings);
    } catch (e) {
      err = e;
    }
    expect(String(err)).toContain("ERR_CLOUDFLARE_TRIGGER");
    expect(String(err)).toContain("app.job Trips.sweep");
    expect(String(err)).toContain("resource.queue Trips.events");
    expect(String(err)).toContain("onMessages: [events]");
  });

  test("@onMessages binds the queue consumer, and @onFiles and @healthCommand are listed in unexpressed.md", async () => {
    const withMore = yamlOf("waypost")
      .replace("              onMessages:\n                - events\n", "              onMessages:\n                - events\n              onFiles:\n                - photos\n")
      .replace(
        "                - runtime.process:\n                    name: web\n                    port: 8787\n                    healthPath: /health\n",
        "                - runtime.process:\n                    name: web\n                    healthCommand:\n                      - worker\n                      - --check\n",
      );
    expect(withMore).not.toBe(yamlOf("waypost"));
    const sites = cloudflareSites(await load("waypost", withMore), await edited("waypost", () => {}));
    const trips = sites.find((s) => s.slug === "trips-api")!;
    const prod = trips.environments.find((e) => e.name === "production")!;
    expect(prod.bindings.some((b) => b.kind === "queue" && b.consumes)).toBe(true);
    expect(prod.facts.some((f) => f.includes("@onFiles") && f.includes("photos"))).toBe(true);
    expect(prod.facts.some((f) => f.includes("@healthCommand") && f.includes("worker --check"))).toBe(true);
  });

  test("a job that is the only user of its queue in its Worker, with its consume grant through a role group, gets its consumer, variables, and product check", async () => {
    const { ERR_PRODUCT_UNSET, settingsFindings } = await import("@metaobjectsdev/pack-delivery");
    // Remove Trips.api's publish grant on events so Trips.sweep is the ONLY user of events in the Worker,
    // and move sweeper's consume grant into role.group consumers via @memberOf.
    const grouped = yamlOf("waypost")
      .replace(
        "                - grant.queue:\n                    resource: events\n                    access: publish\n",
        "",
      )
      .replace(
        "                - grant.queue:\n                    resource: events\n                    access: consume\n",
        "              memberOf:\n                - consumers\n\n          - role.group:\n              name: consumers\n              children:\n                - grant.queue:\n                    resource: events\n                    access: consume\n",
      );
    expect(grouped).not.toBe(yamlOf("waypost"));
    const root = await load("waypost", grouped);
    const production = async (edit: (s: Json) => void) =>
      cloudflareSites(root, await edited("waypost", edit))
        .find((s) => s.slug === "trips-api")!
        .environments.find((e) => e.name === "production")!;

    // 1. On Cloudflare Queues: bound as consume-only consumer (no other user in the Worker).
    const bound = await production(() => {});
    expect(bound.bindings.find((b) => b.of === "waypost::Trips.events")).toMatchObject({
      kind: "queue",
      consumes: true,
      publishes: false,
    });
    expect(bound.facts.some((f) => f.includes("consumes EVENTS through its queue consumer"))).toBe(true);

    // 2. On a non-Cloudflare queue product: not bound, gets its connection variables under sweeper's role, and notes no consumer starts it.
    const elsewhere = await production((s) => void (s.resourceDefaults.cloudflare.queue = { product: "rabbitmq", version: "4" }));
    expect(elsewhere.bindings.some((b) => b.of === "waypost::Trips.events")).toBe(false);
    expect(elsewhere.vars.some((v) => v.name === "EVENTS_NAME" && v.value === "trips-events")).toBe(true);
    expect(elsewhere.vars.some((v) => v.name === "EVENTS_USERNAME" && v.value === "trips_sweeper")).toBe(true);
    expect(elsewhere.secrets.some((v) => v.name === "EVENTS_PASSWORD" && v.key === "TRIPS_SWEEPER_EVENTS_PASSWORD")).toBe(true);
    expect(elsewhere.facts.some((f) => f.includes("No queue consumer starts app.job Trips.sweep"))).toBe(true);

    // 3. Without a queue product in settings: meta verify reports ERR_PRODUCT_UNSET for the group-granted queue.
    const noQueueProduct = await edited("waypost", (s) => void delete s.resourceDefaults.cloudflare.queue);
    const findings = settingsFindings(root, noQueueProduct);
    expect(findings.some((f) => f.code === ERR_PRODUCT_UNSET && f.message.includes("waypost::Trips.events"))).toBe(true);

    // 4. Sibling cases: a service with a group-held consume grant gets ERR_CLOUDFLARE_TRIGGER,
    //    and a service with a group-held publish grant gets publishes: true on the queue binding.
    const serviceGroupConsume = grouped.replace(
      "          - role.service:\n              name: api\n",
      "          - role.service:\n              name: api\n              memberOf:\n                - consumers\n",
    );
    let err: unknown;
    try {
      cloudflareSites(await load("waypost", serviceGroupConsume), await edited("waypost", () => {}));
    } catch (e) {
      err = e;
    }
    expect(String(err)).toContain("ERR_CLOUDFLARE_TRIGGER");
    expect(String(err)).toContain("app.service Trips.api");

    const serviceGroupPublish = grouped
      .replace(
        "          - role.service:\n              name: api\n",
        "          - role.service:\n              name: api\n              memberOf:\n                - publishers\n",
      )
      .replace(
        "          - role.group:\n              name: consumers\n",
        "          - role.group:\n              name: publishers\n              children:\n                - grant.queue:\n                    resource: events\n                    access: publish\n\n          - role.group:\n              name: consumers\n",
      );
    const published = cloudflareSites(await load("waypost", serviceGroupPublish), await edited("waypost", () => {}))
      .find((s) => s.slug === "trips-api")!
      .environments.find((e) => e.name === "production")!;
    expect(published.bindings.find((b) => b.of === "waypost::Trips.events")).toMatchObject({
      kind: "queue",
      consumes: true,
      publishes: true,
    });
  });

  test("a non-job app (app.service) with grant.queue consume is refused with ERR_CLOUDFLARE_TRIGGER, even alongside a job with @onMessages", async () => {
    const serviceConsuming = yamlOf("waypost").replace("                    access: publish\n", "                    access: consume\n");
    expect(serviceConsuming).not.toBe(yamlOf("waypost"));
    const settings = await edited("waypost", () => {});
    for (const model of [serviceConsuming, serviceConsuming.replace("              onMessages:\n                - events\n", "")]) {
      let err: unknown;
      try {
        cloudflareSites(await load("waypost", model), settings);
      } catch (e) {
        err = e;
      }
      expect(String(err)).toContain("ERR_CLOUDFLARE_TRIGGER");
      expect(String(err)).toContain("app.service Trips.api");
      expect(String(err)).toContain("resource.queue Trips.events");
      expect(String(err)).toContain("app.job");
      expect(String(err)).toContain("onMessages: [events]");
    }
  });

  test("an app holding a token for another system's queue creates no binding of that system and only gets adopted variables", async () => {
    const held = (access: string) =>
      yamlOf("waypost")
        .replace("          - role.service:\n              name: api\n", "          - role.service:\n              name: api\n              holds:\n                - Feed.writer\n")
        .replace(
          "    - system.software:\n        name: Docs\n",
          `    - system.software:\n        name: Feed\n        owner: Waypost\n        children:\n          - resource.queue:\n              name: updates\n          - role.token:\n              name: writer\n              heldBy: Trips\n              children:\n                - grant.queue:\n                    resource: updates\n                    access: ${access}\n\n    - system.software:\n        name: Docs\n`,
        );
    const settings = await edited("waypost", () => {});

    for (const access of ["publish", "consume"]) {
      const sites = cloudflareSites(await load("waypost", held(access)), settings);
      const prod = sites.find((s) => s.slug === "trips-api")!.environments.find((e) => e.name === "production")!;
      // Feed's queue is not bound on Trips's Worker; Trips only gets the adopted variables for it.
      expect(prod.bindings.some((b) => b.of === "waypost::Feed.updates")).toBe(false);
      expect(prod.vars.some((v) => v.name === "FEED_UPDATES_NAME")).toBe(true);
      expect(prod.secrets.some((s) => s.name === "FEED_UPDATES_PASSWORD" && s.key === "FEED_WRITER_UPDATES_PASSWORD")).toBe(true);
    }
  });

  test("when a Cloudflare Worker contains both the owner's app and the holder's app, the holder gets its own variables and never the owner's binding", async () => {
    const shared = yamlOf("waypost")
      .replace(
        "          - role.service:\n              name: sweeper\n",
        "          - role.service:\n              name: sweeper\n              holds:\n                - Feed.reader\n",
      )
      .replace(
        "    - system.software:\n        name: Docs\n",
        `    - system.software:
        name: Feed
        owner: Waypost
        children:
          - resource.objectStore:
              name: drops
          - role.service:
              name: feedApi
              children:
                - grant.objectStore:
                    resource: drops
                    access: readWrite
          - role.token:
              name: reader
              heldBy: Trips
              children:
                - grant.objectStore:
                    resource: drops
                    access: read
          - app.service:
              name: api
              runsAs: feedApi
              children:
                - build.command:
                    command: npm run build

    - system.software:
        name: Docs
`,
      )
      .replace(
        "    - deployment.system:\n        name: trips-production\n",
        `    - deployment.system:
        name: feed-production
        system: Feed
        environment: Production
        locations:
          - Anywhere.Edge

    - deployment.system:
        name: trips-production
`,
      );
    // Put Feed.api (owner of Feed.drops) and Trips.sweep (holder of Feed.reader) on one Worker "shared".
    const settings = await edited("waypost", (s) => {
      s.environments.Production.apps["waypost::Feed.api"] = {
        name: "shared",
        main: "dist/worker.js",
        compatibilityDate: "2026-07-01",
      };
      s.environments.Production.apps["waypost::Trips.sweep"] = { name: "shared" };
    });
    const sites = cloudflareSites(await load("waypost", shared), settings);
    const sharedSite = sites.find((s) => s.environments.some((e) => e.cfName === "shared"))!;
    const prod = sharedSite.environments.find((e) => e.name === "production")!;
    // Feed.api gets the R2 binding for Feed.drops.
    expect(prod.bindings.some((b) => b.kind === "r2" && b.of === "waypost::Feed.drops")).toBe(true);
    // Trips.sweep (the holder in system Trips) still gets its own FEED_DROPS_* variables, never swallowed by Feed's binding.
    expect(prod.vars.some((v) => v.name === "FEED_DROPS_BUCKET" && v.value === "feed-drops")).toBe(true);
    expect(prod.secrets.some((s) => s.name === "FEED_DROPS_SECRET_ACCESS_KEY" && s.key === "FEED_READER_DROPS_SECRET_ACCESS_KEY")).toBe(true);
    expect(prod.facts.some((f) => f.includes("FEED_DROPS_BUCKET"))).toBe(false);
  });

  test("pause readers count and consumeOnly note hold when jobs declare @onMessages", async () => {
    // 1. Two jobs on one Worker declare @onMessages on events: one @pausable, one not -> queue is not held and names the unmarked job.
    const twoJobs = yamlOf("waypost").replace(
      "                    pausable: true\n",
      "                    pausable: true\n          - app.job:\n              name: audit\n              runsAs: sweeper\n              onMessages:\n                - events\n",
    );
    const twoJobSettings = await edited("waypost", (s) => {
      s.environments.Production.apps["waypost::Trips.audit"] = { name: "trips" };
    });
    const twoSites = cloudflareSites(await load("waypost", twoJobs), twoJobSettings);
    const twoProd = twoSites.find((s) => s.slug === "trips-api")!.environments.find((e) => e.name === "production")!;
    expect(twoProd.pause.queues).toEqual([]);
    expect(twoProd.pause.notHeld).toContain("queue trips-events is not held: app.job Trips.audit reads it too and is not marked.");

    // 2. Consume-only Worker (no publish grant on the Worker): binding has consumes: true, publishes: false and consumeOnly note is written.
    const consumeOnlyModel = yamlOf("waypost").replace(
      "                - grant.queue:\n                    resource: events\n                    access: publish\n",
      "",
    );
    const consumeSites = cloudflareSites(await load("waypost", consumeOnlyModel), await edited("waypost", () => {}));
    const consumeProd = consumeSites.find((s) => s.slug === "trips-api")!.environments.find((e) => e.name === "production")!;
    expect(consumeProd.bindings.find((b) => b.kind === "queue")).toMatchObject({ consumes: true, publishes: false });
    expect(consumeProd.facts.some((f) => f.includes("consumes EVENTS through its queue consumer, not by address"))).toBe(true);
  });
});

describe("volumes, which Cloudflare has none of", () => {
  const withVolume = (granted: boolean): string => {
    const yaml = yamlOf("quizbowl").replace("          - role.service:\n              name: site\n              children:\n", `          - resource.volume:\n              name: uploads\n\n          - role.service:\n              name: site\n              children:\n${granted ? "                - grant.volume:\n                    resource: uploads\n                    access: read\n" : ""}`);
    expect(yaml).not.toBe(yamlOf("quizbowl"));
    return yaml;
  };
  const refusal = (env: string): string =>
    `ERR_CLOUDFLARE_VOLUME: app.service Quiz.site in ${env} uses resource.volume Quiz.uploads, and Cloudflare gives an app no disk that lasts. Keep the files in a resource.objectStore (R2), or place the app on another target`;

  test("an app that is granted one is refused, in each environment", async () => {
    expect(await problems("quizbowl", () => {}, withVolume(true))).toEqual([refusal("Production"), refusal("Staging")]);
  });

  test("also when the volume exists already", async () => {
    const found = await problems("quizbowl", (s) => void (s.resources = { ...s.resources, "quizbowl::Quiz.uploads": { provision: "existing" } }), withVolume(true));
    expect(found).toEqual([refusal("Production"), refusal("Staging")]);
  });

  test("a Pages project is refused too", async () => {
    const found = await problems("quizbowl", (s) => {
      for (const env of ["Production", "Staging"]) s.environments[env].apps["quizbowl::Quiz.site"] = { product: "pages", name: "quiz", branch: env === "Production" ? "main" : "staging" };
    }, withVolume(true));
    expect(found.filter((p) => p.startsWith("ERR_CLOUDFLARE_VOLUME"))).toEqual([refusal("Production"), refusal("Staging")]);
  });

  test("a volume no app uses is not refused", async () => {
    expect(await problems("quizbowl", () => {}, withVolume(false))).toEqual([]);
  });
});

describe("schedule time zones, which Cloudflare runs in UTC only", () => {
  const withZone = (zone: string): string => {
    const yaml = yamlOf("waypost").replace(
      '              schedule: "0 4 * * 1-5"\n',
      `              schedule: "0 4 * * 1-5"\n              timeZone: ${zone}\n`,
    );
    expect(yaml).not.toBe(yamlOf("waypost"));
    return yaml;
  };

  test("a non-UTC @timeZone is refused", async () => {
    const found = await problems("waypost", () => {}, withZone("America/New_York"));
    expect(found).toEqual([
      'ERR_CLOUDFLARE_SCHEDULE: app.job Trips.sweep: Cloudflare runs schedules in UTC only, and @timeZone is "America/New_York": remove @timeZone and give @schedule in UTC, or run the job on a platform that keeps a zone',
    ]);
  });

  test("an explicit UTC @timeZone is accepted", async () => {
    expect(await problems("waypost", () => {}, withZone("UTC"))).toEqual([]);
  });
});

test("a resource.rdb with product sqlite drops host, port, username and password on Cloudflare and keeps only the database name", async () => {
  const s = await edited("quizbowl", (doc) => {
    doc.resourceDefaults.cloudflare.rdb = { product: "sqlite" };
  });
  const files = new Map(cloudflareTree(await load("quizbowl"), s, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
  const wrangler = files.get("deploy/cloudflare/quiz-site/wrangler.jsonc")!;
  expect(wrangler).toContain('"DB_NAME": "quiz_db"');
  expect(wrangler).not.toContain("DB_HOST");
  expect(wrangler).not.toContain("DB_PORT");
  expect(wrangler).not.toContain("DB_USERNAME");
  expect(wrangler).not.toContain("DB_PASSWORD");
  const skill = files.get(".claude/skills/cloudflare-quiz-site/SKILL.md")!;
  expect(skill).not.toContain("DB_PASSWORD");
  expect(skill).not.toContain("QUIZ_SITE_DB_PASSWORD");
});
