// Which TypeScript project compiles a file, and the `rootDir` it sets.
//
// Read with TypeScript's own config reader, so comments, `extends` and `${configDir}` mean what
// they mean to `tsc`. The CLI does not depend on `typescript`, so the reader is the PROJECT's
// installed copy: a project that runs `tsc` has one. With none installed, with one that has no
// JavaScript API, or with settings that do not parse, every question here answers "unknown" and
// the caller stays silent.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export type TypeScript = typeof import("typescript");

/** The project's own `typescript`, or undefined when it has none this can use. */
export function projectTypeScript(projectRoot: string): TypeScript | undefined {
  try {
    const ts = createRequire(join(resolve(projectRoot), "package.json"))("typescript") as Partial<TypeScript>;
    return typeof ts.getParsedCommandLineOfConfigFile === "function" ? (ts as TypeScript) : undefined;
  } catch {
    return undefined;
  }
}

export function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

export interface TsProject {
  /** Absolute path of the tsconfig file. */
  configPath: string;
  /** Absolute `rootDir`, as set in the file or inherited through `extends`. */
  rootDir?: string | undefined;
  /** Absolute paths of the files its `files` / `include` select. */
  files: ReadonlySet<string>;
  /** Absolute tsconfig paths of its project references. */
  references: readonly string[];
}

/** Reads the TypeScript projects under one project root, each tsconfig at most once. */
export class TsProjects {
  private readonly root: string;
  private readonly read = new Map<string, TsProject | undefined>();

  constructor(private readonly ts: TypeScript, projectRoot: string) {
    this.root = resolve(projectRoot);
  }

  private project(configPath: string): TsProject | undefined {
    if (!this.read.has(configPath)) this.read.set(configPath, this.parse(configPath));
    return this.read.get(configPath);
  }

  private parse(configPath: string): TsProject | undefined {
    if (!existsSync(configPath)) return undefined;
    try {
      const parsed = this.ts.getParsedCommandLineOfConfigFile(configPath, {}, {
        ...this.ts.sys,
        onUnRecoverableConfigFileDiagnostic: () => {},
      });
      if (parsed === undefined) return undefined;
      return {
        configPath,
        rootDir: parsed.options.rootDir === undefined ? undefined : resolve(parsed.options.rootDir),
        files: new Set(parsed.fileNames.map((f) => resolve(f))),
        references: (parsed.projectReferences ?? []).map((r) => resolve(this.ts.resolveProjectReferencePath(r))),
      };
    } catch {
      return undefined;
    }
  }

  /** The tsconfig in `dir` and every project it references, directly or not. */
  projectsAt(dir: string): TsProject[] {
    const out = new Map<string, TsProject>();
    const queue = [join(dir, "tsconfig.json")];
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      if (out.has(path)) continue;
      const project = this.project(path);
      if (project === undefined) continue;
      out.set(path, project);
      queue.push(...project.references);
    }
    return [...out.values()];
  }

  /** The projects that compile `file`: from the nearest directory, up to the project root, that has any. */
  compiling(file: string): TsProject[] {
    const abs = resolve(file);
    for (let dir = dirname(abs); isInside(dir, this.root); dir = dirname(dir)) {
      const found = this.projectsAt(dir).filter((p) => p.files.has(abs));
      if (found.length > 0) return found;
      if (dir === this.root) break;
    }
    return [];
  }

  /**
   * True when `project` sets a `rootDir` that leaves out `dir`, so `tsc` refuses a source file
   * imported from there (TS6059). A directory that a referenced project compiles is not refused:
   * `tsc` reads that project's declarations instead.
   */
  leavesOut(project: TsProject, dir: string): boolean {
    if (project.rootDir === undefined || isInside(dir, project.rootDir)) return false;
    return !project.references.some((path) =>
      [...(this.project(path)?.files ?? [])].some((f) => isInside(f, dir)));
  }
}
