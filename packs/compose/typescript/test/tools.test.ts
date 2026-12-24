// The golden trees checked by the tools that run them: Docker Compose parses and validates every
// compose.yaml and compose.test.yaml once the variables it requires are set, and refuses it while one is missing;
// ShellCheck finds nothing in any deploy.sh or provision.sh. A tool that is not installed skips its
// test, except Docker Compose in the `estate` lane (MO_COMPOSE_LIVE=1), which fails without it.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { COMPOSE_FILE, COMPOSE_TEST_FILE, GOLDEN, LIVE, walk } from "./golden.js";

const has = (cmd: string, ...args: string[]): boolean => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const DOCKER_COMPOSE = has("docker", "compose", "version");
const SHELLCHECK = has("shellcheck", "--version");

/** Every variable a Compose file requires (`${NAME:?}`), in order of first use. */
function requiredVariables(yaml: string): string[] {
  return [...new Set([...yaml.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*):\?[^}]*\}/g)].map((m) => m[1]!))];
}

/** The environment with nothing of the caller's that Compose would read, plus `vars`. */
function env(vars: Record<string, string>): NodeJS.ProcessEnv {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("COMPOSE_") && !k.startsWith("DOCKER_") && /^(PATH|HOME|USER|TMPDIR|XDG_.*)$/.test(k)),
  );
  return { ...base, ...vars };
}

function composeConfig(file: string, vars: Record<string, string>): { status: number | null; stderr: string } {
  const r = spawnSync("docker", ["compose", "-f", file, "config", "--quiet"], { env: env(vars), encoding: "utf8" });
  return { status: r.status, stderr: r.stderr };
}

for (const scenario of readdirSync(GOLDEN).sort()) {
  const files = walk(join(GOLDEN, scenario));
  const composeFiles = files.filter((f) => [COMPOSE_FILE, COMPOSE_TEST_FILE].includes(basename(f)));
  const scripts = files.filter((f) => f.endsWith(".sh"));

  describe(`${scenario}: docker compose config`, () => {
    test.skipIf(!DOCKER_COMPOSE && !LIVE).each(composeFiles.map((f) => [f.slice(GOLDEN.length + 1), f]))("%s", (_name, file) => {
      const yaml = readFileSync(file, "utf8");
      const vars = Object.fromEntries(requiredVariables(yaml).map((v) => [v, `value of ${v}`]));
      const ok = composeConfig(file, vars);
      expect(ok.stderr).toBe("");
      expect(ok.status).toBe(0);
      const [first] = Object.keys(vars);
      // One file per scenario is enough to show Compose refuses a missing variable.
      if (first !== undefined && file === composeFiles[0]) {
        const { [first]: _dropped, ...rest } = vars;
        const missing = composeConfig(file, rest);
        expect(missing.status).not.toBe(0);
        expect(missing.stderr).toContain(first);
      }
    });
  });

  describe(`${scenario}: shellcheck`, () => {
    test.skipIf(!SHELLCHECK).each(scripts.map((f) => [f.slice(GOLDEN.length + 1), f]))("%s", (_name, file) => {
      const r = spawnSync("shellcheck", ["--shell=bash", "--severity=style", file], { encoding: "utf8" });
      expect(r.stdout).toBe("");
      expect(r.status).toBe(0);
    });
  });
}
