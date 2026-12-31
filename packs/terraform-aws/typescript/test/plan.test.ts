// What the planner makes of the settings: each missing or wrong one is named, all in one run; what
// is already there is never made; a queue hides a message for longer than its slowest reader takes.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { WARN_SETTING_UNREAD, settingsFindings } from "@metaobjectsdev/pack-delivery";
import { loadSettingsFile } from "@metaobjectsdev/sdk";
import { TERRAFORM_AWS_SETTINGS_KEYS, TerraformAwsError, terraformAwsTree } from "../src/index.js";
import { FERRYPOINT_SETTINGS, FERRYPOINT_YAML, QUILLHAVEN_SETTINGS, ferrypoint, quillhaven } from "./estates.js";

// The settings file as plain JSON, for a test to change.
type Json = Record<string, any>;
const PRODUCTION = "production/ferry-production/bookings/shared";
const PREVIEW = "preview/ferry-preview/bookings/shared";
const CREWING = "production/ferry-production/crewing/shared";
const BOOKINGS = "ferrypoint::Bookings";

/** Ferrypoint's settings, changed, in a file of their own. */
async function withSettings<T>(change: (s: Json) => void, use: (file: string) => Promise<T>): Promise<T> {
  const json = JSON.parse(readFileSync(FERRYPOINT_SETTINGS, "utf8")) as Json;
  change(json);
  const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-terraform-aws-plan-"));
  try {
    const file = join(dir, "settings.json");
    writeFileSync(file, JSON.stringify(json));
    return await use(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const tree = (change: (s: Json) => void = () => {}, yaml = FERRYPOINT_YAML): Promise<Map<string, string>> =>
  withSettings(change, async (file) => new Map(terraformAwsTree(await ferrypoint(yaml), await loadSettingsFile(file)).map((f) => [f.path.replace("deploy/aws/", ""), f.content])));

async function problems(change?: (s: Json) => void, yaml?: string): Promise<string[]> {
  try {
    await tree(change, yaml);
    return [];
  } catch (e) {
    if (!(e instanceof TerraformAwsError)) throw e;
    return e.problems.map((p) => `${p.code}: ${p.message}`);
  }
}
const production = (s: Json): Json => s["environments"].Production;
const resourceSettings = (s: Json, name: string): Json => (production(s)["resources"][`${BOOKINGS}.${name}`] ??= {});

describe("a target's settings", () => {
  const REQUIRED = ["region", "accountId", "vpc", "subnets", "loadBalancer", "stateBucket", "deployRole"];

  test.each(REQUIRED)("a missing %s is named", async (key) => {
    const found = await problems((s) => delete s["targets"]["ferry-production"][key]);
    expect(found).toEqual([expect.stringContaining(`ERR_TERRAFORM_SETTING: targets.ferry-production.${key} is not set: give `)]);
  });

  test("every missing key of every target is named in one run", async () => {
    const found = await problems((s) => {
      for (const target of Object.values<Json>(s["targets"])) for (const key of REQUIRED) delete target[key];
    });
    expect(found.map((p) => p.split(" ")[1]).sort()).toEqual(["ferry-preview", "ferry-production"].flatMap((t) => REQUIRED.map((key) => `targets.${t}.${key}`)).sort());
  });

  test.each([
    ["region", "Ireland"],
    ["accountId", "1111"],
    ["subnets", "private"],
    ["loadBalancer", "internal-apps"],
    ["loadBalancer", "arn:aws:elasticloadbalancing:eu-west-1:111122223333:loadbalancer/app/a/b"],
    ["stateBucket", "State_Bucket"],
    ["stateRegion", "west"],
    ["stateKeyPrefix", "/estates/"],
    ["deployRole", "arn:aws:iam::111122223333:role/deploy"],
    ["alarmTopic", "arn:aws:sns:eu-west-1:111122223333:on-call"],
  ])("%s: %p is refused", async (key, value) => {
    expect(await problems((s) => (s["targets"]["ferry-production"][key] = value))).toEqual([expect.stringContaining(`targets.ferry-production.${key} is ${JSON.stringify(value)}: give `)]);
  });

  test("one subnet is not enough for a database", async () => {
    const found = await problems((s) => (s["targets"]["ferry-production"].subnets = "subnet-0a"));
    expect(found).toEqual([expect.stringContaining('targets.ferry-production.subnets is "subnet-0a": give two subnets or more')]);
  });

  test("a target nothing is placed on is not checked", async () => {
    expect(await problems((s) => (s["targets"]["spare"] = { platform: "aws", country: "IE" }))).toEqual([]);
  });

  test("a key nothing reads is reported with the nearest one, and neither example has one", async () => {
    const unread = async (file: string, root: Promise<MetaRoot>): Promise<string[]> =>
      settingsFindings(await root, await loadSettingsFile(file), [TERRAFORM_AWS_SETTINGS_KEYS]).filter((f) => f.code === WARN_SETTING_UNREAD).map((f) => f.message);
    expect(await unread(FERRYPOINT_SETTINGS, ferrypoint())).toEqual([]);
    expect((await unread(QUILLHAVEN_SETTINGS, quillhaven())).filter((m) => m.includes("terraform-aws/"))).toEqual([]);
    const typo = await withSettings((s) => (s["targets"]["ferry-production"].alarmTopics = "x"), (file) => unread(file, ferrypoint()));
    expect(typo).toEqual([expect.stringContaining("alarmTopics")]);
    expect(typo[0]).toContain("alarmTopic");
  });
});

describe("a resource that is already there", () => {
  test("is looked up, and gives no resource block", async () => {
    const files = await tree();
    const crewing = [...files].filter(([path]) => path.startsWith(CREWING)).map(([, content]) => content).join("\n");
    expect(crewing).not.toMatch(/^resource /m);
    expect(crewing).toContain('data "aws_rds_cluster" "roster"');
    expect(crewing).toContain('data "aws_sqs_queue" "payroll"');
    expect(files.get(`${PRODUCTION}/buckets.tf`)).toContain('data "aws_s3_bucket" "receipts"');
    expect(files.get(`${PRODUCTION}/buckets.tf`)).not.toContain('"aws_s3_bucket_public_access_block" "receipts"');
    // Where the settings do not say so, the same bucket is made.
    expect(files.get(`${PREVIEW}/buckets.tf`)).toContain('resource "aws_s3_bucket" "receipts"');
  });

  test("must say its name: a guess could be somebody else's", async () => {
    const found = await problems((s) => {
      delete production(s)["resources"][`${BOOKINGS}.receipts`].name;
      delete production(s)["resources"]["ferrypoint::Crewing.roster"].cluster;
      delete production(s)["resources"]["ferrypoint::Crewing.payroll"].name;
    });
    expect(found).toEqual([
      expect.stringContaining("environments.Production.resources.ferrypoint::Bookings.receipts.name is not set: give the name of the bucket"),
      expect.stringContaining("environments.Production.resources.ferrypoint::Crewing.roster.cluster is not set: give the identifier of the Aurora cluster"),
      expect.stringContaining("environments.Production.resources.ferrypoint::Crewing.payroll.name is not set: give the name of the queue"),
    ]);
  });
});

describe("a queue's visibility timeout", () => {
  const visibility = async (change?: (s: Json) => void, yaml?: string): Promise<[string, string]> => {
    const queues = (await tree(change, yaml)).get(`${PRODUCTION}/queues.tf`)!;
    return [...queues.matchAll(/visibility_timeout_seconds = (\d+)/g)].map((m) => m[1]!) as [string, string];
  };

  test("is six times its reader's timeout, or the setting", async () => {
    expect(await visibility()).toEqual(["720", "180"]);
  });

  test("a job's timeout is 30 seconds when none is set, and a service's is unknown", async () => {
    const without = await visibility((s) => {
      production(s)["apps"] = {};
      delete resourceSettings(s, "sailingChanges")["visibilityTimeoutSeconds"];
    });
    expect(without).toEqual(["180", "30"]);
  });

  test("a reader whose timeout is unknown is named with its setting", async () => {
    const notes = (await tree()).get("unexpressed.md")!;
    const [preview, standing] = notes.split("## production/");
    expect(preview).toContain("its reader `Bookings.desk` has no `timeoutSeconds`");
    expect(preview).toContain("`environments.Preview.apps.ferrypoint::Bookings.desk.timeoutSeconds`");
    expect(standing).not.toContain("has no `timeoutSeconds`");
  });

  test("an app started by an event the queue carries is its reader", async () => {
    const api = `    - api.eventing:
        name: ChangeApi
        children:
          - operation.event:
              name: changed
              outputRef: SailingRef

    - system.software:
        name: Bookings
`;
    const yaml = FERRYPOINT_YAML.replace("    - system.software:\n        name: Bookings\n", api).replace(
      "          - resource.rdb:\n              name: db\n",
      `          - resource.queue:
              name: changes
              carries: [ChangeApi]

          - role.service:
              name: applier
              children:
                - grant.api:
                    api: ChangeApi

          - app.job:
              name: applyChange
              runsAs: applier
              onEvents: [ChangeApi.changed]

          - resource.rdb:
              name: db
`,
    ).replace("              public: true\n", "              public: true\n              provides: [ChangeApi]\n");
    const queues = (await tree((s) => (production(s)["apps"][`${BOOKINGS}.applyChange`] = { timeoutSeconds: 600 }), yaml)).get(`${PRODUCTION}/queues.tf`)!;
    expect(queues).toMatch(/name += "production-[a-z-]*changes"\n[^}]*visibility_timeout_seconds = 3600\n/);
  });

  test("a setting no longer than the reader's timeout is refused, and names the reader", async () => {
    expect(await problems((s) => (resourceSettings(s, "confirmations")["visibilityTimeoutSeconds"] = 120))).toEqual([
      "ERR_TERRAFORM_SETTING: environments.Production.resources.ferrypoint::Bookings.confirmations.visibilityTimeoutSeconds is 120: give more than 120 seconds, the timeout of its reader Bookings.sendConfirmations: a message would be handed out again while it is still worked on",
    ]);
  });

  test("a reader slower than the longest time SQS can hide a message is refused", async () => {
    expect(await visibility((s) => (production(s)["apps"][`${BOOKINGS}.sendConfirmations`].timeoutSeconds = 40_000))).toEqual(["43200", "180"]);
    const found = await problems((s) => (production(s)["apps"][`${BOOKINGS}.sendConfirmations`].timeoutSeconds = 43_200));
    expect(found).toEqual([expect.stringContaining("apps.ferrypoint::Bookings.sendConfirmations.timeoutSeconds is 43200: give less than 43200 seconds")]);
  });
});

describe("a queue's alarms", () => {
  const count = (text: string, what: string): number => text.split(what).length - 1;
  test("two for a queue with a dead-letter queue, one without, which is noted", async () => {
    expect(count((await tree()).get(`${PRODUCTION}/queues.tf`)!, 'resource "aws_cloudwatch_metric_alarm"')).toBe(4);
    const one = await tree(undefined, FERRYPOINT_YAML.replace("name: confirmations\n              deadLetter: true", "name: confirmations"));
    expect(count(one.get(`${PRODUCTION}/queues.tf`)!, 'resource "aws_cloudwatch_metric_alarm"')).toBe(3);
    expect(one.get("unexpressed.md")).toContain("`Bookings.confirmations` has no dead-letter queue in the model");
  });
});

describe("a database's settings", () => {
  test.each([
    ["instanceClass", "db.serverless", "this version does not write Aurora Serverless"],
    ["instances", 0, "a number of instances from 1 to 16"],
    ["backupDays", 36, "a number of days up to 35"],
    ["version", "latest", "Aurora's PostgreSQL version"],
    ["cluster", "Bookings", "a cluster identifier"],
    ["name", "bookings-db", "a database name"],
  ])("%s: %p is refused", async (key, value, wants) => {
    const found = await problems((s) => (resourceSettings(s, "db")[key] = value));
    expect(found).toEqual([expect.stringContaining(`environments.Production.resources.ferrypoint::Bookings.db.${key} is ${JSON.stringify(value)}: give `)]);
    expect(found[0]).toContain(wants);
  });

  test("the instance class and the version have no default", async () => {
    const found = await problems((s) => {
      delete s["resourceDefaults"].aws.rdb.instanceClass;
      delete s["resourceDefaults"].aws.rdb.version;
    });
    // Production sets its own instance class; the preview's database has neither.
    expect(found).toEqual([
      expect.stringContaining("environments.Production.resources.ferrypoint::Bookings.db.version is not set"),
      expect.stringContaining("environments.Preview.resources.ferrypoint::Bookings.db.instanceClass is not set"),
      expect.stringContaining("environments.Preview.resources.ferrypoint::Bookings.db.version is not set"),
    ]);
  });

  test("an ephemeral environment's data can be deleted, a standing one's cannot", async () => {
    const files = await tree();
    expect(files.get(`${PRODUCTION}/databases.tf`)).toMatch(/deletion_protection += true\n +skip_final_snapshot += false/);
    expect(files.get(`${PREVIEW}/databases.tf`)).toMatch(/deletion_protection += false\n +skip_final_snapshot += true/);
    expect(files.get(`${PREVIEW}/buckets.tf`)).toMatch(/force_destroy = true/);
  });
});

describe("a provision whose locations share a target", () => {
  const notes = async (replication: string): Promise<string> => {
    const yaml = FERRYPOINT_YAML.replace("              name: Harbour\n", "              name: Harbour\n              children:\n                - location.zone:\n                    name: a\n                - location.zone:\n                    name: b\n").replace(
      "    - deployment.system:\n        name: bookings-preview\n",
      `    - provision.resource:
        name: bookings-db
        resource: Bookings.db
        environment: Production
        replication: ${replication}
        locations:
          - Strait.Harbour.a
          - Strait.Harbour.b

    - deployment.system:
        name: bookings-preview
`,
    );
    return (await tree(undefined, yaml)).get("unexpressed.md")!;
  };

  test("says that a standby is not made", async () => {
    expect(await notes("standby")).toContain("`Bookings.db`: this is the only copy. The standby that provision `bookings-db` asks for is not made. For an instance that takes over, set `instances` to 2 or more.");
  });

  test.each(["none", "multiWriter"])("says that %s gets one for the target", async (replication) => {
    const found = await notes(replication);
    expect(found).toContain("`Bookings.db`: provision `bookings-db` names 2 locations, and these files have one for each target it is on (1)");
    expect(found).not.toContain("Each target has its own");
  });
});

describe("names", () => {
  test("a model name the pack also uses for a lookup of its own gives no address twice", async () => {
    const yaml = FERRYPOINT_YAML.replaceAll("receipts", "state").replaceAll("payroll", "vpc");
    const files = await tree((s) => {
      const resources = production(s)["resources"];
      resources[`${BOOKINGS}.state`] = resources[`${BOOKINGS}.receipts`];
      resources["ferrypoint::Crewing.vpc"] = resources["ferrypoint::Crewing.payroll"];
      delete resources[`${BOOKINGS}.receipts`];
      delete resources["ferrypoint::Crewing.payroll"];
    }, yaml);
    for (const stack of [PRODUCTION, CREWING]) {
      const own = [...files].filter(([path]) => path.startsWith(`${stack}/`)).map(([, content]) => content).join("\n");
      const declared = [...own.matchAll(/^(?:data "[^"]+"|run) "[^"]+"/gm)].map((m) => m[0]);
      expect(declared).toEqual([...new Set(declared)]);
    }
  });

  test("two resources cannot have one AWS name", async () => {
    const found = await problems((s) => (resourceSettings(s, "confirmations")["name"] = "payroll-intake"));
    expect(found).toEqual([]); // the other one is not made, only looked up
    const clash = await problems((s) => {
      resourceSettings(s, "receipts")["provision"] = "create";
      resourceSettings(s, "receipts")["name"] = "www.ferrypoint.example";
    });
    expect(clash).toEqual([expect.stringContaining('ERR_TERRAFORM_NAME_CLASH: Bookings.site in Production on ferry-production and Bookings.receipts in Production on ferry-production would both be S3 bucket "www.ferrypoint.example"')]);
  });

  test("an ordered queue's name must end in .fifo", async () => {
    const found = await problems((s) => (resourceSettings(s, "sailingChanges")["name"] = "sailings"));
    expect(found).toEqual([expect.stringContaining('sailingChanges.name is "sailings": give a queue name of at most 80 characters that ends in .fifo')]);
  });

  test("a queue's name leaves room for its dead-letter queue's", async () => {
    const name = "q".repeat(75);
    expect(await problems((s) => (resourceSettings(s, "confirmations")["name"] = name))).toEqual([expect.stringContaining(`confirmations.name is ${JSON.stringify(name)}: give a shorter queue name`)]);
  });

  test("two systems whose names are one directory are refused", async () => {
    const found = await problems(undefined, FERRYPOINT_YAML.replace("name: Crewing\n", "name: bookings\n").replace("system: Crewing\n", "system: bookings\n"));
    expect(found.filter((p) => p.includes("rename one of them"))).toContainEqual(expect.stringContaining(`would both be written to deploy/aws/${PRODUCTION}`));
  });
});
