// deploy.sh runs BUILD_COMMAND inside an exported commit and copies release/ into .release.
// A build command that tidies the source folder (removing deploy/) must not break the deploy.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SETTINGS, YAML, lighthouse } from "./lighthouse.js";
import { render } from "./render.js";

const SCRIPT = "deploy/host/production/beacon/beacon-01/api/deploy.sh";
const TIDY_BUILD = "find . -mindepth 1 -maxdepth 1 ! -name app -exec rm -rf {} +";

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

test("a build command that tidies the source folder does not remove release/ before deploy.sh copies it", async () => {
  const tidyYaml = YAML.replace("sh app/build.sh", TIDY_BUILD);
  expect(tidyYaml).not.toBe(YAML);
  const files = await render(await lighthouse(tidyYaml), SETTINGS);

  const root = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-systemd-tidy-"));
  scratch.push(root);
  const repo = join(root, "repo");
  const hostDir = join(root, "host-app");
  const bin = join(root, "bin");
  const activatedFile = join(root, "activated");
  mkdirSync(join(repo, "app"), { recursive: true });
  mkdirSync(hostDir, { recursive: true });
  mkdirSync(bin, { recursive: true });

  for (const [path, content] of files) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  writeFileSync(join(repo, "app", "built.txt"), "ok\n");

  // Stand-in for ssh: runs the incoming tarball unpack locally into hostDir and records the activated staging directory.
  writeFileSync(
    join(bin, "ssh"),
    `#!/usr/bin/env bash
set -euo pipefail
# Drop -o BatchMode=yes and host argument; the remaining argument is the remote shell command.
while [ "$#" -gt 1 ]; do
  case "$1" in
    -o) shift 2 ;;
    *) shift; break ;;
  esac
done
cmd="$1"
case "$cmd" in
  "id -u"*) echo 0 ;;
  *" check"*) cat >/dev/null; printf 'dir=%s\\nrunning=\\n' "$HOST_DIR" ;;
  *"tar\\ -xzf"*) bash -c "$cmd" ;;
  *" activate "*)
    cat >/dev/null
    eval "set -- $cmd"
    # Last argument is the staging directory passed to host.sh activate <commit> <staging>.
    printf '%s\\n' "\${*: -1}" > "$ACTIVATED_FILE"
    ;;
  *) echo "unexpected ssh command: $cmd" >&2; exit 99 ;;
esac
`,
    { mode: 0o755 },
  );

  const git = (...args: string[]): void => {
    const r = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@lighthouse.example", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  };
  git("init", "--quiet");
  git("add", "-A");
  git("commit", "--quiet", "-m", "initial");
  git("tag", "v1.0.0");

  const r = spawnSync("bash", [join(repo, SCRIPT)], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      HOME: root,
      TMPDIR: root,
      HOST_DIR: hostDir,
      ACTIVATED_FILE: activatedFile,
    },
  });
  expect({ status: r.status, out: `${r.stdout}${r.stderr}` }).toMatchObject({ status: 0 });
  expect(existsSync(activatedFile)).toBe(true);
  const staging = readFileSync(activatedFile, "utf8").trim();
  expect(existsSync(join(staging, "app", "built.txt"))).toBe(true);
  expect(existsSync(join(staging, "deploy"))).toBe(false);
  expect(existsSync(join(staging, ".release", "release.env"))).toBe(true);
  expect(existsSync(join(staging, ".release", "units", "beacon-production-api.service"))).toBe(true);
});
