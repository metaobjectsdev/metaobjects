// Where an app's volumes are inside it, for every pack that mounts one (ADR-0070 Amendment 10).
// The model says which app reaches which volume, and whether it writes; the path is a target's
// matter: `/mnt/<volume in kebab case>`, or the volume's `mountPath` setting for an image that
// insists on its own. No pack works out the default itself.

import { RESOURCE_SUBTYPE_VOLUME, toKebabCase, type MetaData } from "@metaobjectsdev/metadata";
import { resolveResource, type Resolved, type Settings } from "@metaobjectsdev/sdk";
import { DEFAULT_MOUNT_ROOT, ERR_SETTING_INVALID_VALUE, SETTING_MOUNT_PATH } from "./constants.js";
import { nodeAddress, usesOf } from "./placement.js";
import { envRef } from "./settings-rules.js";

/** One volume an app has. */
export interface VolumeMount {
  readonly resource: MetaData;
  /** No grant the app holds on it writes. The widest access wins, as {@link usesOf} says. */
  readonly readOnly: boolean;
  /** The path inside the app's container. */
  readonly containerPath: string;
}

/** Where an app runs: what a mount path may differ by. */
export interface MountedAt {
  readonly app: MetaData;
  readonly environment: MetaData;
  readonly target: string;
  /** Provision name per resource address, for `environments.<Env>.provisions.<provision>.mountPath`. */
  readonly provisions?: ReadonlyMap<string, string>;
}

/** A mount path that cannot be used, or two volumes of one app on one path. */
export interface MountProblem {
  readonly message: string;
  /** The settings key that says it. */
  readonly path?: readonly string[];
}

/** Raised by {@link volumeMounts} when a `mountPath` setting cannot be used. */
export class VolumeMountError extends Error {
  readonly code = ERR_SETTING_INVALID_VALUE;
  constructor(readonly problems: readonly string[]) {
    super(`${ERR_SETTING_INVALID_VALUE}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "VolumeMountError";
  }
}

/** What is wrong with `path` as a mount path, or undefined. */
function pathProblem(path: unknown): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/")) return "it is not an absolute path";
  if (path === "/") return "it is the root directory";
  if (path.slice(1).split("/").some((part) => part === "" || part === "." || part === "..")) return "it has an empty, `.` or `..` part";
  if (/[\s,:]/.test(path)) return "it holds a space, a comma or a colon";
  return undefined;
}

/** The `mountPath` setting of a volume on a target, when one is given. */
export function mountPathSetting(
  settings: Settings,
  resource: MetaData,
  environment: MetaData,
  target: string,
  provision?: string,
): Resolved | undefined {
  const env = envRef(environment);
  return resolveResource(settings, {
    kind: resource.subType,
    target,
    resource: nodeAddress(resource),
    ...(env !== undefined ? { environment: env } : {}),
    ...(provision !== undefined ? { provision } : {}),
  }).values.get(SETTING_MOUNT_PATH);
}

/** What is wrong with a `mountPath` setting, or undefined when it can be used. */
export function mountPathProblem(resource: MetaData, setting: Resolved): MountProblem | undefined {
  const why = pathProblem(setting.value);
  if (why === undefined) return undefined;
  return {
    message: `${SETTING_MOUNT_PATH} ${JSON.stringify(setting.value)} of volume "${nodeAddress(resource)}" cannot be used: ${why}. Give an absolute path below the root, such as "${DEFAULT_MOUNT_ROOT}/${toKebabCase(resource.name)}"`,
    ...(setting.path !== undefined ? { path: setting.path } : {}),
  };
}

/** The app's volumes in order of name, and what is wrong with their paths. */
export function readVolumeMounts(at: MountedAt, settings: Settings): { mounts: VolumeMount[]; problems: MountProblem[] } {
  const problems: MountProblem[] = [];
  const mounts: VolumeMount[] = [];
  const byPath = new Map<string, MetaData>();
  const volumes = usesOf(at.app)
    .filter((u) => u.resource.subType === RESOURCE_SUBTYPE_VOLUME)
    .sort((a, b) => (a.resource.name < b.resource.name ? -1 : a.resource.name > b.resource.name ? 1 : 0));
  for (const { resource, writes } of volumes) {
    const setting = mountPathSetting(settings, resource, at.environment, at.target, at.provisions?.get(nodeAddress(resource)));
    const bad = setting === undefined ? undefined : mountPathProblem(resource, setting);
    if (bad !== undefined) {
      problems.push(bad);
      continue;
    }
    const containerPath = setting === undefined ? `${DEFAULT_MOUNT_ROOT}/${toKebabCase(resource.name)}` : String(setting.value);
    const first = byPath.get(containerPath);
    if (first !== undefined) {
      problems.push({
        message: `app "${nodeAddress(at.app)}" has volumes "${nodeAddress(first)}" and "${nodeAddress(resource)}" on one path, ${containerPath}: give one of them another ${SETTING_MOUNT_PATH}`,
        ...(setting?.path !== undefined ? { path: setting.path } : {}),
      });
      continue;
    }
    byPath.set(containerPath, resource);
    mounts.push({ resource, readOnly: !writes, containerPath });
  }
  return { mounts, problems };
}

/**
 * The volumes `at.app` has, in order of name: the one answer every pack mounts from. An app that
 * runs as no role has none. Throws {@link VolumeMountError} for a `mountPath` that cannot be used.
 */
export function volumeMounts(at: MountedAt, settings: Settings): VolumeMount[] {
  const { mounts, problems } = readVolumeMounts(at, settings);
  if (problems.length > 0) throw new VolumeMountError(problems.map((p) => p.message));
  return mounts;
}
