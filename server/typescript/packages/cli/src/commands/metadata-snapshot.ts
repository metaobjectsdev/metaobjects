import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  buildRegistryManifest, canonicalSerialize, databaseDefaultExpression, plainDefault, referrerPackageFor, resolveRef, topLevelNodeOf,
  type MetaData,
} from "@metaobjectsdev/metadata";
import {
  FIELD_ATTR_SECRET, SYSTEM_ATTR_OWNER, TYPE_FIELD, TYPE_ORGANIZATION, TYPE_SYSTEM,
} from "@metaobjectsdev/metadata/constants";
import { isLibraryFileId } from "@metaobjectsdev/metadata/library";
import {
  DEFAULT_METAOBJECTS_DIR, defaultLoadMemoryProviders, LOCK_FILE, readLock, type Lock,
} from "@metaobjectsdev/sdk";
import { parseMetadataSnapshotArgs, type MetadataSnapshotFlags } from "../lib/args.js";
import { describeError } from "../lib/error-text.js";
import { loadWholeModel, type WholeModel } from "../lib/load-whole-model.js";
import { log } from "../lib/log.js";
import { readSnapshotChecks, type SnapshotChecks } from "../lib/snapshot-checks.js";
import { declaredEnvironments, environmentNamed, type SnapshotEnvironment } from "../lib/snapshot-environments.js";
import { assertRepositoryTop, pathBases, type PathBases } from "../lib/snapshot-paths.js";
import { snapshotDependencies, snapshotSources } from "../lib/snapshot-sources.js";
import { cliVersion } from "../lib/version.js";
import { writeArtifact } from "../lib/write-artifact.js";

/** The version of the file format, and of each fact block this command writes. */
const FORMAT_VERSION = 1;
const BLOCK_VERSION = 1;
const CLI_PACKAGE = "@metaobjectsdev/cli";

interface FactBlock {
  version: number;
  data: Record<string, unknown>;
}

/**
 * `meta metadata-snapshot`: write the project's metadata snapshot, the one file a server that
 * reads snapshots needs (docs/features/metadata-snapshot-format.md, ADR-0071). It sends nothing.
 *
 * Exit codes: 0 written; 1 the model, the config, the lock file or a published package has an
 * error, or a `@secret` field has a literal `@default` or `@dbDefault`; 2 a bad flag, a bad `--checks` file, a name
 * neither the model nor the command line gives, an `--environment` that is not one of those the
 * project declares, or a `--repository` when the top of the repository is not known.
 */
export async function metadataSnapshotCommand(args: string[], cwd: string): Promise<number> {
  let flags: MetadataSnapshotFlags;
  let checks: SnapshotChecks | undefined;
  try {
    flags = parseMetadataSnapshotArgs(args);
    checks = flags.checks === undefined ? undefined : await loadChecks(resolve(cwd, flags.checks), flags.checks);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }

  // Strict, because the reader is: a model that loads only leniently could not be read back.
  const loaded = await loadWholeModel(cwd, { base: defaultLoadMemoryProviders, strict: true, uniqueFileIds: true });
  if (loaded === undefined) return 1;

  const written = secretsWithDefault(loaded.root);
  if (written.length > 0) {
    log.error(
      `metadata-snapshot: a @secret field has its value written as its default, and the file would carry it: ` +
        `${written.join(", ")}. Remove the default and set the value where the application runs.`,
    );
    return 1;
  }

  const environments = declaredEnvironments(loaded);
  let sender: Sender;
  let environment: SnapshotEnvironment | undefined;
  let bases: PathBases;
  try {
    sender = senderOf(loaded, flags);
    environment = flags.environment === undefined ? undefined : environmentNamed(flags.environment, environments);
    bases = pathBases(
      loaded.collection.configDir,
      flags.repositoryRoot === undefined ? undefined : resolve(cwd, flags.repositoryRoot),
    );
    if (flags.repository !== undefined) assertRepositoryTop(bases);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }

  let dependencies: FactBlock | undefined;
  try {
    dependencies = await dependenciesFact(loaded.collection.configDir, bases);
  } catch (err) {
    log.error(`cannot read ${DEFAULT_METAOBJECTS_DIR}/${LOCK_FILE}: ${describeError(err)}`);
    return 1;
  }

  let sources: FactBlock;
  try {
    sources = { version: BLOCK_VERSION, data: await snapshotSources(loaded, cwd, bases, flags.repository) };
  } catch (err) {
    log.error(`cannot say what this project's files declare and publish: ${describeError(err)}`);
    return 1;
  }

  const model: unknown = JSON.parse(canonicalSerialize(loaded.root));
  const vocabulary = buildRegistryManifest(loaded.registry);
  const snapshot = {
    header: {
      formatVersion: FORMAT_VERSION,
      metamodelVersion: vocabulary.metamodelVersion,
      ...sender,
      ...(environment !== undefined ? { environment: environment.name } : {}),
      ...(flags.build !== undefined ? { build: flags.build } : {}),
      createdAt: new Date().toISOString(),
      modelHash: hashOf(model),
    },
    model,
    vocabulary,
    facts: {
      build: buildFact(flags),
      ...(environment !== undefined ? { runtime: { version: BLOCK_VERSION, data: environment.runtime } } : {}),
      ...(environments.size > 0
        ? { environments: { version: BLOCK_VERSION, data: Object.fromEntries(environments) } }
        : {}),
      sources,
      ...(dependencies !== undefined ? { dependencies } : {}),
      ...(loaded.collection.tenancy !== undefined ? { tenancy: { version: BLOCK_VERSION, data: { ...loaded.collection.tenancy } } } : {}),
      ...(loaded.collection.appendOnly !== undefined ? { appendOnly: { version: BLOCK_VERSION, data: { objects: [...loaded.collection.appendOnly] } } } : {}),
      ...(checks !== undefined ? { checks: { version: BLOCK_VERSION, data: checks.data } } : {}),
    },
  };
  const json = `${JSON.stringify(snapshot, null, 2)}\n`;

  if (checks !== undefined && checks.withheld > 0) {
    log.warn(
      `metadata-snapshot: withheld ${checks.withheld} text(s) or value(s) of ${flags.checks} that can quote a setting, ` +
        `a host name or stored data. Every check's result is in the file.`,
    );
  }
  await writeArtifact("metadata-snapshot", json, cwd, flags.out);
  return 0;
}

/** A SQL string or number, with a cast after it: the parts of an expression that carry a value. */
const SQL_VALUE_PARTS =
  /::\s*(?:"[^"]*"|[\w.]+)(?:\s+(?:varying|precision|with(?:out)?\s+time\s+zone))?(?:\s*\([\d,\s]*\))?(?:\s*\[\])*|\bE'(?:[^'\\]|\\.|'')*'|(?:\b[NBX])?'(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\w*)\$[\s\S]*?\$\1\$|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/gi;

/**
 * True when a `@dbDefault` is made only of literals and operators (`'open'`, `('a')::text`, `'a' || 'b'`):
 * it holds a value, as a plain `@default` does. A function call or a keyword makes it an expression.
 */
function holdsLiteralValue(expression: string): boolean {
  const rest = expression.replace(SQL_VALUE_PARTS, "");
  return rest !== expression && /^[\s()+\-*/%|&^~<>=!,.]*$/.test(rest);
}

/** Every declared field whose effective `@secret` and literal default would put a secret in the file. */
function secretsWithDefault(node: MetaData, path = ""): string[] {
  // ADR-0039 sanctioned own: the walk visits each declaration once, on the node that declares it.
  return node.ownChildren().flatMap((child) => {
    const here = path === "" ? child.name : `${path}.${child.name}`;
    const nested = secretsWithDefault(child, here);
    // Resolving: either attribute may be inherited via extends.
    if (child.type !== TYPE_FIELD || child.attr(FIELD_ATTR_SECRET) !== true) return nested;
    const expression = databaseDefaultExpression(child);
    const holdsValue = expression === undefined ? plainDefault(child) !== undefined : holdsLiteralValue(expression);
    return holdsValue ? [here, ...nested] : nested;
  });
}

/** The hash as the format page defines it, over the model exactly as the file holds it. */
function hashOf(model: unknown): string {
  return `sha256-${createHash("sha256").update(`${JSON.stringify(model, null, 2)}\n`).digest("hex")}`;
}

async function loadChecks(path: string, asGiven: string): Promise<SnapshotChecks> {
  try {
    return readSnapshotChecks(await readFile(path, "utf8"));
  } catch (err) {
    throw new Error(
      `--checks ${asGiven} is not the output of \`meta verify --format json\`: ${describeError(err)}`,
    );
  }
}

/** Only what this command knows (its own version) and what the command line gave. */
function buildFact(flags: MetadataSnapshotFlags): FactBlock {
  return {
    version: BLOCK_VERSION,
    data: {
      ...(flags.commit !== undefined ? { commit: flags.commit } : {}),
      ...(flags.buildVersion !== undefined ? { version: flags.buildVersion } : {}),
      ...(flags.builtAt !== undefined ? { builtAt: flags.builtAt } : {}),
      tools: { [CLI_PACKAGE]: cliVersion() },
    },
  };
}

/**
 * The lock file as it is on disk (`readLock` checks it, and drops a key it does not know), with
 * the path of each dependency written by the snapshot's path rule.
 */
async function dependenciesFact(configDir: string, bases: PathBases): Promise<FactBlock | undefined> {
  if ((await readLock(configDir)) === undefined) return undefined;
  const text = await readFile(join(configDir, DEFAULT_METAOBJECTS_DIR, LOCK_FILE), "utf8");
  return { version: BLOCK_VERSION, data: snapshotDependencies(JSON.parse(text) as Lock, configDir, bases) };
}

// ---------------------------------------------------------------------------
// who sent it
// ---------------------------------------------------------------------------

interface Sender {
  organization: string;
  application: string;
}

/** The command line's names, else the ones the project's own declared system gives. */
function senderOf(model: WholeModel, flags: MetadataSnapshotFlags): Sender {
  const systems = ownSystems(model);
  const application = flags.application ?? applicationOf(systems);
  if (flags.organization !== undefined) return { organization: flags.organization, application };

  // Under --application, the system of that name speaks for the owner when there is one.
  const named = systems.filter((s) => s.name === application);
  const owners = new Set((named.length > 0 ? named : systems).flatMap((s) => organizationOf(model, s) ?? []));
  const [organization] = owners;
  if (organization === undefined) {
    throw new Error("the model does not say which organization runs this application. Pass --organization <name>.");
  }
  if (owners.size > 1) {
    throw new Error(
      `this project's systems belong to ${owners.size} organizations (${[...owners].join(", ")}). ` +
        "Pass --organization <name>.",
    );
  }
  return { organization, application };
}

function applicationOf(systems: readonly MetaData[]): string {
  const [system] = systems;
  if (system === undefined) {
    throw new Error("this project declares no system to name the application. Pass --application <name>.");
  }
  if (systems.length > 1) {
    throw new Error(
      `this project declares ${systems.length} systems (${systems.map((s) => s.name).join(", ")}). ` +
        "Pass --application <name>.",
    );
  }
  return system.name;
}

/** The systems this project declares itself: not a dependency's, a reference source's or a library's. */
function ownSystems({ collection, root }: WholeModel): MetaData[] {
  const own = (file: string): boolean => !collection.referenceIds.has(file) && !isLibraryFileId(file);
  return root.children().filter(
    (n) =>
      n.type === TYPE_SYSTEM && !n.isAbstract && !collection.imported(n.resolutionKey()) &&
      "files" in n.source && n.source.files.some(own),
  );
}

/** The organization a system's owner is, or is a part of. */
function organizationOf({ root }: WholeModel, system: MetaData): string | undefined {
  const ref = system.attr(SYSTEM_ATTR_OWNER);
  if (typeof ref !== "string") return undefined;
  const { node } = resolveRef(root, ref, referrerPackageFor(system, SYSTEM_ATTR_OWNER), {
    ownerType: TYPE_ORGANIZATION,
    lastType: TYPE_ORGANIZATION,
  });
  return node === undefined ? undefined : topLevelNodeOf(node).name;
}
