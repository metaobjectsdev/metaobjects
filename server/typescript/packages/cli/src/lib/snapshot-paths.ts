// How a metadata snapshot names a place on this machine (docs/features/metadata-snapshot-format.md).
//
// A snapshot leaves the machine, so no path in it may say where the project is checked out or
// who checked it out. A place is named from the project's folder, else from the top of the
// repository, else by its own last name.
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path, { type PlatformPath } from "node:path";
import { findGitRoot } from "./git-root.js";

export type PathOrigin = "project" | "repository" | "outside";

export interface SnapshotPath {
  path: string;
  from: PathOrigin;
}

/** The folders a path may be written from: real (no link in them) and absolute. */
export interface PathBases {
  project: string;
  /** The top of the repository. Absent when there is none, or none that is safe to write from. */
  repository?: string;
  home: string;
}

/** What a folder is called from itself. */
const SAME_FOLDER = ".";

/**
 * `target` as a path from `base`, or undefined when it is not in `base`. A `base` that holds the
 * home folder does not count for a target inside that home: the path would name the user.
 */
function pathWithin(base: string, target: string, home: string, p: PlatformPath): string | undefined {
  const down = (from: string, to: string): string | undefined => {
    const rel = p.relative(from, to);
    return rel === ".." || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel) ? undefined : rel;
  };
  const rel = down(base, target);
  if (rel === undefined) return undefined;
  const toHome = down(base, home);
  if (toHome !== undefined && toHome !== "" && down(home, target) !== undefined) return undefined;
  return rel === "" ? SAME_FOLDER : rel.split(p.sep).join("/");
}

/** Name `target`, a real absolute path. `p` is the platform's path rules (a test passes Windows'). */
export function snapshotPath(target: string, bases: PathBases, p: PlatformPath = path): SnapshotPath {
  const inProject = pathWithin(bases.project, target, bases.home, p);
  if (inProject !== undefined) return { path: inProject, from: "project" };
  const inRepository =
    bases.repository === undefined ? undefined : pathWithin(bases.repository, target, bases.home, p);
  if (inRepository !== undefined) return { path: inRepository, from: "repository" };
  return { path: outsideName(target, bases.home, p), from: "outside" };
}

/** The last name of a path, except for a home folder, whose last name is the user's. */
function outsideName(target: string, home: string | undefined, p: PlatformPath): string {
  const parent = p.dirname(target);
  const isHome = target === home || /^(home|users)$/i.test(p.relative(p.parse(target).root, parent));
  return (isHome ? "" : p.basename(target)) || SAME_FOLDER;
}

/** Name a Windows path met on another platform, where it cannot be looked up. */
export function foreignWindowsPath(target: string): SnapshotPath {
  return { path: outsideName(path.win32.normalize(target), undefined, path.win32), from: "outside" };
}

/** The project's folder from the top of the repository, or undefined when no top is known. */
export function projectInRepository(bases: PathBases): string | undefined {
  return bases.repository === undefined
    ? undefined
    : pathWithin(bases.repository, bases.project, bases.home, path);
}

/** `p` with every link resolved. A path that does not exist keeps its missing part as it is. */
export function realPath(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    const parent = path.dirname(p);
    return parent === p ? p : path.join(realPath(parent), path.basename(p));
  }
}

/**
 * The folders this project's paths are written from. The top of the repository is
 * `repositoryRoot` when the sender names it, else the nearest folder that holds `.git`; git
 * itself is never asked. Throws when `repositoryRoot` is not a folder that holds the project.
 */
export function pathBases(projectDir: string, repositoryRoot: string | undefined): PathBases {
  const project = realPath(projectDir);
  const home = realPath(homedir());
  const top = repositoryRoot === undefined ? findGitRoot(project) : realPath(repositoryRoot);
  const usable =
    top !== undefined && top !== path.parse(top).root && pathWithin(top, project, home, path) !== undefined;
  if (usable) return { project, repository: top, home };
  if (repositoryRoot === undefined) return { project, home };
  const isFolder = statSync(repositoryRoot, { throwIfNoEntry: false })?.isDirectory() === true;
  throw new Error(
    isFolder
      ? "--repository-root must be a folder that holds this project, and not one that holds home folders"
      : "--repository-root is not a folder",
  );
}

/**
 * Refuse a `--repository` when its top is not known. Every path would then start at the project,
 * and two projects of one repository would seem to share each file whose path is the same.
 */
export function assertRepositoryTop(bases: PathBases): void {
  if (bases.repository !== undefined) return;
  throw new Error(
    "--repository needs the top of the repository, and none was found from .git; " +
      "name that folder with --repository-root <dir>",
  );
}

/** Names joined by `/`, as in `acme/shop` or `git.example.com/acme/shop`. */
const REPOSITORY_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;
/** Prefixes only a token has: GitHub, GitLab, Slack, AWS, Google, and a JSON web token. */
const TOKEN_PREFIX =
  /(^|[/._-])(gh[opsur]_|github_pat_|gl(pat|dt|rt|cbt|ptt|ft|soat|agent)-|xox[a-z]-|(AKIA|ASIA)[A-Z0-9]{12}|AIza|eyJ)/;
/** Prefixes a name can have too: a token when a long value with a digit in it follows. */
const LIKELY_TOKEN = /(^|\/)(sk[-_]|npm_|pypi-|hf_|dop_v1_)(?=[^/]*\d)[A-Za-z0-9_-]{16,}/;
const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
/** One unbroken run this long, with letters and digits both, is a key and not a name. */
const TOKEN_RUN = /[A-Za-z0-9_]{32,}/g;

/** Refuse a `--repository` that is an address or a credential. The value is never repeated. */
export function assertRepositoryName(value: string): void {
  const expected = "expected a name such as acme/shop";
  if (value.includes("://") || value.includes("@")) {
    throw new Error(`--repository takes a name, not an address: it may not hold '://' or '@'; ${expected}`);
  }
  const longRuns = value.match(TOKEN_RUN) ?? [];
  const isToken =
    [TOKEN_PREFIX, LIKELY_TOKEN, UUID].some((p) => p.test(value)) ||
    longRuns.some((r) => /\d/.test(r) && /[A-Za-z]/.test(r));
  if (isToken) {
    throw new Error(`--repository looks like a token, and is not written; ${expected}`);
  }
  if (!REPOSITORY_NAME.test(value)) {
    throw new Error(`--repository is not a name; ${expected} (letters, digits, '.', '_' and '-', with '/' between names)`);
  }
}
