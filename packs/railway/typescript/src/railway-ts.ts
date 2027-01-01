/**
 * `.railway/railway.ts`: Railway's Infrastructure as Code file, in the `railway/iac` DSL of
 * the `railway` npm package (3.17.0; docs.railway.com/infrastructure-as-code/reference). The
 * `build` and `deploy` blocks use the SDK's `BuildConfig` and `DeployConfig` names, which the
 * reference page does not list.
 *
 * The file is a named partial, so it manages only the services and databases it declares. One
 * branch per environment the model deploys to; Railway passes the environment being planned in
 * `ctx.environment`.
 */
import { BUILD_SUBTYPE_COMMAND, BUILD_SUBTYPE_DOCKERFILE, checkedCommand, nodeAddress } from "@metaobjectsdev/pack-delivery";
import { FILE_DEPLOY, FILE_PROVISION, FILE_RAILWAY_TS, FILE_SYNC_SECRETS, FILE_UNEXPRESSED, RAILWAY_IAC_MODULE, RAILWAY_SDK_VERSION, RESTART_POLICY } from "./constants.js";
import { local, type Project, type RailwayEnvironment, type Service, type Variable } from "./plan.js";

/** Code written as it is, not as a JSON value. */
class Code {
  constructor(readonly text: string) {}
}

type Value = string | number | boolean | Code | Commented | readonly Value[] | { readonly [key: string]: Value | undefined };
type Block = Record<string, Value | undefined>;

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function key(k: string): string {
  return IDENT.test(k) ? k : JSON.stringify(k);
}

/** An object whose entries each carry a trailing `// comment`. */
class Commented {
  constructor(
    readonly entries: Readonly<Record<string, Value>>,
    readonly comments: ReadonlyMap<string, string>,
  ) {}
}

/** A value as TypeScript source, one entry per line, at `indent`. */
function lit(v: Value, indent: string): string {
  let comments: ReadonlyMap<string, string> = new Map();
  if (v instanceof Commented) {
    comments = v.comments;
    v = v.entries;
  }
  if (v instanceof Code) return v.text;
  if (typeof v !== "object") return JSON.stringify(v);
  const inner = `${indent}  `;
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    return `[\n${v.map((x) => `${inner}${lit(x as Value, inner)},`).join("\n")}\n${indent}]`;
  }
  const entries = Object.entries(v as Block).filter((e): e is [string, Value] => e[1] !== undefined);
  if (entries.length === 0) return "{}";
  const lines = entries.map(([k, x]) => {
    const note = comments.get(k);
    return `${inner}${key(k)}: ${lit(x, inner)},${note === undefined ? "" : ` // ${note}`}`;
  });
  return `{\n${lines.join("\n")}\n${indent}}`;
}

/** The block when any of its entries is set, else undefined (the key is then left out). */
function nonEmpty(block: Block): Block | undefined {
  return Object.values(block).some((x) => x !== undefined) ? block : undefined;
}

function buildBlock(s: Service): Block | undefined {
  const b = s.build;
  const out: Block = {};
  if (b?.kind === BUILD_SUBTYPE_DOCKERFILE && s.dockerfile !== undefined) {
    out["builder"] = "DOCKERFILE";
    out["dockerfilePath"] = s.dockerfile;
  }
  if (b?.kind === BUILD_SUBTYPE_COMMAND && b.command !== undefined) out["buildCommand"] = b.command;
  out["watchPatterns"] = s.watch.length === 0 ? undefined : s.watch;
  return nonEmpty(out);
}

function deployBlock(s: Service): Block | undefined {
  const p = s.process;
  return nonEmpty({
    startCommand: s.checked !== undefined && p?.command !== undefined ? checkedCommand(nodeAddress(s.node), s.checked, p.command) : p?.command,
    healthcheckPath: p?.healthPath,
    healthcheckTimeout: p?.healthTimeoutSeconds,
    restartPolicyType: p?.restart === undefined ? undefined : RESTART_POLICY[p.restart],
    drainingSeconds: p?.drainSeconds,
    cronSchedule: s.cron,
  });
}

function sourceCall(s: Service, imports: Set<string>): Code | undefined {
  const source = s.source;
  if (source === undefined || "upload" in source) return undefined;
  if ("image" in source) {
    imports.add("image");
    return new Code(`image(${JSON.stringify(source.image)})`);
  }
  imports.add("github");
  const set = Object.entries({ branch: source.branch, rootDirectory: source.rootDirectory, checkSuites: source.checkSuites }).filter(([, v]) => v !== undefined);
  const tail = set.length === 0 ? "" : `, { ${set.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ")} }`;
  return new Code(`github(${JSON.stringify(source.repo)}${tail})`);
}

/** An output of a declared database, through the constant the branch declares. */
function databaseOutput(database: string, output: string): Code {
  return new Code(`databases${member(database)}.env.${output}`);
}

const member = (name: string): string => (IDENT.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

function variableValue(v: Variable, imports: Set<string>): Value {
  if (v.value === undefined) {
    imports.add("preserve");
    return new Code("preserve()");
  }
  return typeof v.value === "string" ? v.value : databaseOutput(v.value.database, v.value.output);
}

function serviceCall(env: RailwayEnvironment, s: Service, imports: Set<string>, indent: string): string {
  const domains = s.hosts.map((domain) => (s.port === undefined ? domain : { domain, port: s.port }));
  const config: Block = {
    source: sourceCall(s, imports),
    build: buildBlock(s),
    deploy: deployBlock(s),
    domains: domains.length === 0 ? undefined : domains,
    replicas: env.region !== undefined ? { [env.region]: s.replicas ?? 1 } : s.replicas,
    volumeMounts: s.mount === undefined ? undefined : { [s.mount.path]: new Code(`volumes${member(s.mount.volume)}`) },
    env: new Commented(Object.fromEntries(s.variables.map((v) => [v.name, variableValue(v, imports)])), new Map(s.variables.map((v) => [v.name, v.from]))),
  };
  return `service(${JSON.stringify(s.name)}, ${lit(config, indent)})`;
}

function branch(project: Project, env: RailwayEnvironment, imports: Set<string>): string {
  const i = "    ";
  const lines = [`  if (ctx.environment === ${JSON.stringify(env.name)}) {`];
  const resources: string[] = [];
  if (env.databases.length > 0) {
    lines.push(`${i}const databases = {`);
    for (const d of env.databases) {
      imports.add(d.engine);
      const at = env.region === undefined ? "" : `, { region: ${JSON.stringify(env.region)} }`;
      lines.push(`${i}  // resource.${d.node.subType} ${local(d.node)}`, `${i}  ${key(d.name)}: ${d.engine}(${JSON.stringify(d.name)}${at}),`);
    }
    lines.push(`${i}};`);
    resources.push(`${i}    ...Object.values(databases),`);
  }
  if (env.volumes.length > 0) {
    imports.add("volume");
    lines.push(`${i}const volumes = {`);
    for (const v of env.volumes) {
      const set = Object.entries({ region: env.region, sizeMB: v.sizeMB }).filter(([, x]) => x !== undefined);
      const config = set.length === 0 ? "" : `, { ${set.map(([k, x]) => `${k}: ${JSON.stringify(x)}`).join(", ")} }`;
      lines.push(`${i}  // resource.${v.node.subType} ${local(v.node)}`, `${i}  ${key(v.name)}: volume(${JSON.stringify(v.name)}${config}),`);
    }
    lines.push(`${i}};`);
    resources.push(`${i}    ...Object.values(volumes),`);
  }
  for (const s of env.services) {
    imports.add("service");
    const uploaded = s.source !== undefined && "upload" in s.source ? `: uploaded by ${FILE_DEPLOY} (railway up)` : "";
    resources.push(`${i}    // app.${s.node.subType} ${local(s.node)}${uploaded}`, `${i}    ${serviceCall(env, s, imports, `${i}    `)},`);
  }
  lines.push(
    `${i}return project(${JSON.stringify(project.name)}, {`,
    ...(resources.length === 0 ? [`${i}  resources: [],`] : [`${i}  resources: [`, ...resources, `${i}  ],`]),
    `${i}});`,
    "  }",
  );
  return lines.join("\n");
}

export function renderRailwayTs(project: Project, header: readonly string[]): string {
  const imports = new Set(["defineRailway", "project"]);
  const branches = project.environments.map((env) => branch(project, env, imports));
  const kept = project.environments.some((e) => e.services.some((s) => s.variables.some((v) => v.value === undefined)));
  const synced = project.environments.some((e) => e.services.some((s) => s.variables.some((v) => v.copy !== undefined)));
  const generated = project.environments.some((e) => e.databases.some((d) => d.logins.length > 0));
  const by = [...(synced ? [`${FILE_SYNC_SECRETS} copies it from its store`] : []), ...(generated ? [`${FILE_PROVISION} sets a database login's`] : [])];
  return [
    ...header,
    `// Railway Infrastructure as Code for project ${project.name}, in the \`${RAILWAY_IAC_MODULE}\` DSL of the`,
    `// \`railway\` npm package ${RAILWAY_SDK_VERSION}.`,
    "//",
    "// Railway does not read this file during a deploy. It takes effect when `railway config apply`",
    "// runs against an environment; `railway config plan` previews it. Both need the SDK beside it:",
    `// \`npm install --no-save --prefix .railway railway@${RAILWAY_SDK_VERSION}\`. ${FILE_DEPLOY} does both.`,
    "//",
    `// A named partial: it manages only the ${project.environments.some((e) => e.volumes.length > 0) ? "services, databases and volumes" : "services and databases"} below, and an apply deletes one it`,
    `// declared before and no longer does. What it cannot hold is in ../../${FILE_UNEXPRESSED}.`,
    "// It owns every variable of its services: an apply deletes one it does not name.",
    ...(kept ? [`// preserve() names a variable whose value Railway holds and this file never does${by.length === 0 ? "" : `: ${by.join(", ")}`}.`] : []),
    `import { ${[...imports].sort().join(", ")} } from ${JSON.stringify(RAILWAY_IAC_MODULE)};`,
    "",
    `export const partial = ${JSON.stringify(project.partial)};`,
    "",
    "export default defineRailway((ctx) => {",
    ...branches,
    `  throw new Error(\`${FILE_RAILWAY_TS}: the model deploys nothing to environment "\${ctx.environment}" (it deploys to: ${project.environments.map((e) => e.name).join(", ")})\`);`,
    "});",
    "",
  ].join("\n");
}
