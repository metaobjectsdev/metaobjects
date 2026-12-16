// What the plan refuses, all at once, and what it reads from where.
import { describe, expect, test } from "bun:test";
import { CloudflareError, cloudflareSites, cloudflareTree } from "../src/index.js";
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

  test("a deploy token kept where the scripts cannot read it", async () => {
    const found = await problems("quizbowl", (s) => {
      s.secrets.stores.production = { product: "openbao", address: "https://bao.example.com" };
    });
    expect(found).toContain("ERR_CLOUDFLARE_SETTING: secrets.default is store production, a openbao store: the deploy scripts read the token with keys-axi, so keep it in an infisical store");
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
    const files = cloudflareTree(await load("quizbowl"), settings);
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
    const files = cloudflareTree(await load("quizbowl"), settings);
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
