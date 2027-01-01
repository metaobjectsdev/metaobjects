// deploy.sh and rollback.sh of a golden project run for real over several releases, with a stand-in for
// docker first on PATH that keeps volumes in a directory, fails to start the images it is told to, and as
// Compose does stops before it starts anything when a variable is unset or an image cannot be fetched.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOLDEN } from "./golden.js";

const PROJECT = "deploy/docker/production/tides/harbour-01";
const NAME = "tides-production-harbour-01";
const DOCKER = `#!/usr/bin/env bash
case "$*" in
  "compose config --no-interpolate"*) ;;
  "compose "*" up "* | "compose up "* | "compose "*" config --quiet" | "compose config --quiet" | "compose "*" pull "*)
    file=compose.yaml
    [ "$2" != --project-directory ] || file="$5"
    for v in $(grep -o '\${[A-Z_]*:?' "$file" | tr -d '\${:?' | sort -u); do
      [ -n "\${!v:-}" ] || { echo "required variable $v is missing a value" >&2; exit 15; }
    done
    case "$*" in *" config "*) exit 0 ;; esac
    case " $GONE " in *" \${TIDES_WEB_IMAGE##*:} "*) echo "web cannot be fetched" >&2; exit 18 ;; esac
    case "$*" in *" pull "*) exit 0 ;; esac ;;
esac
case "$*" in
  "volume create "*)
    shift 2; labels=()
    while [ "$1" = --label ]; do labels+=("$2"); shift 2; done
    printf '%s\\n' "\${labels[@]}" > "$STUB/volumes/$1" ;;
  "volume ls "*"--filter name="*) (cd "$STUB/volumes" && ls | grep -Fx -- "\${!##name=}") || true ;;
  "volume inspect "*.paused*) sed -n 's/^dev.metaobjects.paused=//p' "$STUB/volumes/\${!#}" ;;
  "volume inspect "*.held*) sed -n 's/^dev.metaobjects.held=//p' "$STUB/volumes/\${!#}" ;;
  "volume ls "*"--filter label="*) filter="\${!#}"; (cd "$STUB/volumes" && grep -lxF -- "\${filter#label=}" * 2>/dev/null) || true ;;
  "volume inspect "*.kept*) sed -n 's/^dev.metaobjects.kept=//p' "$STUB/volumes/\${!#}" ;;
  "volume inspect "*.runs*) sed -n 's/^dev.metaobjects.runs=//p' "$STUB/volumes/\${!#}" ;;
  "volume rm "*) shift 2; for v in "$@"; do rm "$STUB/volumes/$v"; done ;;
  "image inspect "*image.version*) echo 1.0.0 ;;
  "image inspect "*metaobjects.model*) echo sha256:model ;;
  "image inspect "*RepoDigests*) echo "\${!#}" | sed 's/:\\([^:]*\\)$/@sha256:\\1/' ;;
  "image inspect "*RepoTags*) echo "\${!#}" | sed 's/@sha256:/:/' ;;
  *valkey-cli*) cat >/dev/null; echo OK ;;
  *" psql "*) cat >/dev/null ;;
  "compose config --no-interpolate"*) cat compose.yaml ;;
  "ps "*config-hash*) [ ! -f "$STUB/running" ] || cat "$STUB/running" ;;
  "ps "*) [ ! -f "$STUB/others" ] || cat "$STUB/others" ;;
  "compose "*" up "* | "compose up "* | "stop "* | "rm "*)
    file=compose.yaml
    [ "$2" != --project-directory ] || file="$5"
    echo "\${*//$file/FILE} web=\${TIDES_WEB_IMAGE##*:} version=$RELEASE_VERSION note=$(sed -n 's/^# note: //p' "$file" 2>/dev/null)" >> "$STUB/log"
    case "$*" in *" up "*) echo "web=\${TIDES_WEB_IMAGE##*:}-$RELEASE_COMMIT" > "$STUB/running" ;; esac
    # Ctrl-C while the app is waited for.
    case "$*" in *"--wait"*web*) [ "\${TIDES_WEB_IMAGE##*:}" != "$CUT" ] || { kill -INT "$PPID"; exit 130; } ;; esac
    # Only the wait for the app fails, as when it does not start.
    case "$*" in *"--wait"*web*) case " $BAD " in *" \${TIDES_WEB_IMAGE##*:} "*) echo "web exited (1)" >&2; exit 17 ;; esac ;; esac ;;
esac
`;

// A clock that is a second later at each reading: a kept release is named by the second it was kept in.
const DATE = `#!/usr/bin/env bash
n=$(($(cat "$STUB/clock" 2>/dev/null || echo 1700000000) + 1))
echo "$n" > "$STUB/clock"
exec /usr/bin/env -i PATH=/usr/bin:/bin date --date="@$n" "$@"
`;

const staged: string[] = [];
afterAll(() => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
});

/** A checkout and a Docker host that outlive one run. */
function site() {
  const [dir, stub] = ["site", "stub"].map((n) => mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), `pack-compose-${n}-`))) as [string, string];
  staged.push(dir, stub);
  cpSync(join(GOLDEN, "harbour"), dir, { recursive: true });
  for (const d of ["volumes", "bin"]) mkdirSync(join(stub, d));
  writeFileSync(join(stub, "bin/docker"), DOCKER, { mode: 0o755 });
  writeFileSync(join(stub, "bin/date"), DATE, { mode: 0o755 });
  const project = join(dir, PROJECT);
  const git = (...args: string[]): string =>
    spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  const passwords = Object.fromEntries([...readFileSync(join(project, "provision.sh"), "utf8").matchAll(/\$\{(\w+):\?/g)].map((m) => [m[1]!, "a password"]));
  let tag = "2.1.0";
  const run = (script: string, args: readonly string[] = [], bad = "", cut = "", more: Readonly<Record<string, string | undefined>> = {}) => {
    writeFileSync(join(stub, "log"), "");
    const r = spawnSync("bash", [join(project, script), ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: `${join(stub, "bin")}:${process.env.PATH ?? ""}`, HOME: dir, STUB: stub, BAD: bad, CUT: cut, GONE: "", ...passwords, ...more },
    });
    return { status: r.status, out: r.stdout, err: r.stderr, log: readFileSync(join(stub, "log"), "utf8").trim().split("\n") };
  };
  return {
    run,
    git,
    others: (text: string) => writeFileSync(join(stub, "others"), text),
    /** What control.sh pause leaves behind: the services it holds, or with none its end. */
    pause: (held: string) =>
      held === "" ? rmSync(join(stub, "volumes", `${NAME}-paused`)) : writeFileSync(join(stub, "volumes", `${NAME}-paused`), `dev.metaobjects.paused=2026-01-01T00:00:00Z ops\ndev.metaobjects.held=${held}\n`),
    password: Object.keys(passwords).find((v) => v.includes("WEB"))!,
    kept: () => readdirSync(join(stub, "volumes")).sort(),
    volume: (name: string) => readFileSync(join(stub, "volumes", name), "utf8"),
    /** Generates, commits and deploys the release whose apps have `to` as their tag. */
    release: (to: string, bad = "", cut = "") => {
      for (const f of ["compose.yaml", "deploy.sh", "rollback.sh"]) {
        const path = join(project, f);
        const text = readFileSync(path, "utf8").replaceAll(tag, to);
        writeFileSync(path, f === "compose.yaml" ? `${text.replace(/^# note: .*\n/m, "")}# note: ${to}\n` : text);
      }
      tag = to;
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", to);
      git("tag", `v${to}`);
      return run("deploy.sh", [], bad, cut);
    },
  };
}

test("a release that fails is replaced by the last good one, and the output names both", () => {
  const s = site();
  expect(s.release("2.1.0").status).toBe(0);
  expect(s.kept()).toHaveLength(1);
  const good = s.git("rev-parse", "HEAD").slice(0, 12);
  const r = s.release("2.2.0", "2.2.0");
  expect(r.status).toBe(17);
  const bad = s.git("rev-parse", "HEAD").slice(0, 12);
  expect(r.err).toContain(
    `${NAME}: release 2.2.0 (commit ${bad}, web registry.harbour.example/tides/web:2.2.0) failed: rolling back to 2.1.0 (commit ${good}, web registry.harbour.example/tides/web:2.1.0). A rollback swaps code only: the database schema stays as the migration left it.`,
  );
  expect(r.err).toContain(`${NAME}: rolled back: release 2.1.0 (commit ${good}, web registry.harbour.example/tides/web:2.1.0) is running again and passed its health checks. Release 2.2.0`);
  // The app alone, with its own image, version and Compose file; nothing starts or changes the database.
  expect(r.log.slice(-2)).toEqual([
    "compose --project-directory . --file FILE up -d --no-deps web web=2.1.0 version=2.1.0 note=2.1.0",
    "compose --project-directory . --file FILE up -d --no-deps --wait web web=2.1.0 version=2.1.0 note=2.1.0",
  ]);
  expect(s.kept()).toHaveLength(1);
});

test("with no earlier good release it says so and leaves things as they are", () => {
  const s = site();
  const r = s.release("2.1.0", "2.1.0");
  expect(r.status).toBe(17);
  expect(r.err).toContain("failed. No earlier release is kept as good, so there is nothing to go back to. What was started stays.");
  expect(r.log.at(-1)).toStartWith("compose up -d --no-deps --wait ");
  expect(s.kept()).toEqual([]);
});

test("the last good release that fails again is said to be it", () => {
  const s = site();
  s.release("2.1.0");
  const again = s.run("deploy.sh", [], "2.1.0");
  expect([again.status, again.err.includes("It was already the last good release, so there is nothing to go back to")]).toEqual([17, true]);
});

const wentTo = (r: { log: string[] }): string | undefined => / web=(\S+) /.exec(r.log.at(-1)!)?.[1];

test("a way back that fails too is said, and neither release it left is chosen again", () => {
  const s = site();
  s.release("2.1.0");
  s.release("2.2.0");
  const both = s.release("2.3.0", "2.2.0 2.3.0");
  expect(both.status).toBe(17);
  expect(both.err).toContain("THE ROLLBACK FAILED TOO: release 2.2.0 ");
  expect(both.err).toContain("README.md says what to do: Go back a version.");
  expect(wentTo(s.run("rollback.sh"))).toBe("2.1.0");

  const byHand = site();
  byHand.release("2.1.0");
  byHand.release("2.2.0");
  expect(byHand.run("rollback.sh", [], "2.1.0").err).toContain("THE ROLLBACK FAILED: release 2.1.0 ");
  const none = byHand.run("rollback.sh");
  expect([none.status, none.log]).toEqual([1, [""]]);
  expect(wentTo(byHand.run("rollback.sh", ["2.2.0"]))).toBe("2.2.0");
}, 20_000);

test("after a deploy that was cut off, the newest good release is started, not the one before it", () => {
  const s = site();
  s.release("2.1.0");
  s.release("2.2.0");
  expect(s.release("2.3.0", "", "2.3.0").status).toBe(130);
  expect(wentTo(s.run("rollback.sh"))).toBe("2.2.0");

  const one = site();
  one.release("2.1.0");
  one.release("2.2.0", "", "2.2.0");
  expect(wentTo(one.run("rollback.sh"))).toBe("2.1.0");
}, 20_000);

test("a release a rollback left is not chosen until it passes again, and one kept release that runs leaves nothing", () => {
  const s = site();
  s.release("2.1.0");
  const only = s.run("rollback.sh");
  expect([only.status, only.log]).toEqual([1, [""]]);
  expect(only.err).toContain("nothing was changed");
  s.release("2.2.0");
  expect(wentTo(s.run("rollback.sh"))).toBe("2.1.0");
  expect(s.release("2.3.0", "2.3.0").status).toBe(17);
  expect(s.run("rollback.sh").status).toBe(1);
  expect(s.release("2.2.0").status).toBe(0);
  expect(wentTo(s.run("rollback.sh"))).toBe("2.1.0");
}, 20_000);

test("rollback.sh goes back one release, then further, and to a named one", () => {
  const s = site();
  for (const v of ["2.1.0", "2.2.0", "2.3.0"]) expect(s.release(v).status).toBe(0);
  expect(s.run("rollback.sh", ["--list"]).out.split("\n").map((l) => l.split(" ")[0])).toEqual(["2.3.0", "2.2.0", "2.1.0", ""]);
  const one = s.run("rollback.sh");
  expect({ status: one.status, err: one.err }).toEqual({ status: 0, err: "" });
  expect(one.out).toContain("going back to 2.2.0 ");
  expect(one.log.at(-1)).toContain("web=2.2.0 version=2.2.0 note=2.2.0");
  expect(s.run("rollback.sh").out).toContain("rolled back: release 2.1.0 ");
  const none = s.run("rollback.sh");
  expect([none.status, none.log]).toEqual([1, [""]]);
  expect(none.err).toContain("nothing was changed");

  s.release("2.4.0");
  expect(s.run("rollback.sh", ["9.9.9"]).err).toContain("9.9.9 is not kept here.");
  expect(s.run("rollback.sh", ["registry.harbour.example/tides/web:2.1.0"]).status).toBe(0);
  const commit = s.git("rev-parse", "v2.1.0");
  expect(s.run("rollback.sh", [commit.slice(0, 9)]).status).toBe(0);
  for (const args of [["-x"], ["--list", "x"], ["a", "b"]]) expect(s.run("rollback.sh", args).status).toBe(2);
}, 20_000);

test("five releases are kept, and none holds a password", () => {
  const s = site();
  for (const v of ["1", "2", "3", "4", "5", "6"]) s.release(`2.1.${v}`);
  expect(s.kept()).toHaveLength(5);
  const kept = Buffer.from(/kept=(.*)/.exec(s.volume(s.kept()[0]!))![1]!, "base64");
  const text = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(kept)));
  expect(text).toContain("version 2.1.2\n");
  expect(text).toContain("${TIDES_WEB_DB_PASSWORD:?}");
  expect(text).not.toContain("a password");
}, 20_000);

test("a service only the failed release has is removed", () => {
  const s = site();
  s.release("2.1.0");
  s.others("aaa web\nbbb feed\n");
  const r = s.release("2.2.0", "2.2.0");
  expect(r.log.filter((l) => /^(stop|rm) /.test(l)).map((l) => l.split(" web=")[0])).toEqual(["stop bbb", "rm bbb"]);
});

test("a try that stops before anything started changes nothing, and the next one starts the right release", () => {
  const s = site();
  for (const v of ["2.1.0", "2.2.0", "2.3.0"]) s.release(v);
  s.others("aaa web\nbbb feed\n");
  const before = s.kept();
  for (const [why, more] of [["is missing a value", { [s.password]: undefined }], ["cannot be fetched", { GONE: "2.2.0" }]] as const) {
    for (const args of [[], ["2.2.0"]]) {
      const stopped = s.run("rollback.sh", args, "", "", more);
      expect([stopped.status, stopped.log]).toEqual([1, [""]]);
      expect(stopped.err).toContain(why);
      expect(stopped.err).toContain("nothing was changed");
      expect(stopped.err).not.toContain("is not healthy");
      expect(s.kept()).toEqual(before);
    }
  }
  expect(wentTo(s.run("rollback.sh"))).toBe("2.2.0");
}, 20_000);

test("a deploy that stops before anything started leaves the release that runs good", () => {
  const s = site();
  s.release("2.1.0");
  s.release("2.2.0");
  const before = s.kept();
  // provision.sh asks for the passwords first: without it the apps' own check is what stops.
  const stopped = s.run("deploy.sh", [], "", "", { [s.password]: undefined });
  expect(stopped.status).not.toBe(0);
  expect(s.kept()).toEqual(before);
  s.release("2.3.0", "2.3.0");
  expect(wentTo(s.run("rollback.sh", ["--list"]))).toBeUndefined();
  expect(s.run("rollback.sh", ["--list"]).out).toMatch(/^2\.2\.0 .*, running$/m);
}, 20_000);

test("a way back that is cut off after it changed something does not leave its release good", () => {
  const s = site();
  for (const v of ["2.1.0", "2.2.0", "2.3.0"]) s.release(v);
  expect(s.run("rollback.sh", [], "", "2.2.0").status).not.toBe(0);
  expect(wentTo(s.run("rollback.sh"))).toBe("2.1.0");
}, 20_000);

test("a release deployed during a pause is not gone back to, until a deploy has checked it", () => {
  const s = site();
  s.release("2.1.0");
  s.pause("web");
  const unchecked = s.release("2.2.0", "2.2.0");
  expect(unchecked.status).toBe(0);
  expect(unchecked.out).toContain("2.2.0");
  expect(unchecked.out).toContain("a pause holds web, so it was not checked");
  expect(s.kept()).toHaveLength(2);
  s.pause("");
  expect(wentTo(s.release("2.3.0", "2.2.0 2.3.0"))).toBe("2.1.0");

  // Resumed and deployed once more, it is good.
  s.pause("web");
  s.release("2.4.0");
  s.pause("");
  expect(s.run("deploy.sh").status).toBe(0);
  expect(wentTo(s.release("2.5.0", "2.5.0"))).toBe("2.4.0");
}, 20_000);

test("a held service nothing checks does not keep a release from being good", () => {
  const s = site();
  s.pause("something-else");
  s.release("2.1.0");
  expect(wentTo(s.release("2.2.0", "2.2.0"))).toBe("2.1.0");
}, 20_000);

test("going back or deploying again during a pause keeps the mark a release had, and gives none", () => {
  const s = site();
  s.release("2.1.0");
  s.release("2.2.0");
  s.pause("web");
  const back = s.run("rollback.sh");
  expect([back.status, wentTo(back)]).toEqual([0, "2.1.0"]);
  expect(back.out).not.toContain("passed its health checks");
  // The good one deployed again is still good; the one the rollback left is still left.
  const again = (tag: string): string => {
    s.git("checkout", "-q", tag);
    const r = s.run("deploy.sh");
    expect(r.status).toBe(0);
    return r.out;
  };
  expect(again("v2.1.0")).not.toContain("not kept as good");
  expect(again("v2.2.0")).toContain("not kept as good");
  s.pause("");
  expect(wentTo(s.release("2.3.0", "2.3.0"))).toBe("2.1.0");
}, 20_000);
