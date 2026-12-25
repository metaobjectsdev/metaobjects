#!/usr/bin/env python3
"""Conformance run times and memory, per port: record, compare, fetch.

  measure --out <dir> --port <port> --suite <name> -- <command...>
      Run one conformance runner, then add its wall time, CPU time, peak RSS and (where the
      runner exposes it) per-test times to <dir>/conformance-metrics.json. The exit status is
      the runner's, always: a failure to record is a warning on stderr and nothing more.
  compare <report-or-dir> [<report-or-dir>...] [--cases N]
      One table, every port, each run's numbers and the change from the run before it. A
      directory is one run: every report under it (one per CI job) is merged.
  fetch --out <dir> [--workflow conformance.yml] [--branch main] [--limit 10]
      Download the conformance-metrics artifacts of a workflow's recent runs with `gh`, one
      directory per run, ready for `compare`.

Record only: there are no thresholds, and nothing here fails a conformance run. The report
format is documented in README.md beside this file ("Conformance run times and memory").
Standard library only; Python 3.8+.
"""
import argparse
import contextlib
import datetime
import glob
import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

SCHEMA = "metaobjects.conformance-metrics.v1"
REPORT_NAME = "conformance-metrics.json"
# The order every table lists the ports in. A port missing from every run still gets a row,
# so a gap in the record reads as a gap, not as a port that does not exist.
PORTS = ["typescript", "python", "java", "kotlin", "csharp", "rust"]
REPO = Path(__file__).resolve().parents[2]


def warn(msg):
    print("conformance-metrics: " + msg, file=sys.stderr)


# ── measure ──────────────────────────────────────────────────────────────────

def plan_cases(cmd, scratch):
    """Return (command, reader) for a runner: the command with a per-test reporter added where
    the runner has one, and a function that reads the per-test times after it ran. reader is
    None when the runner exposes no per-test time (cargo test); the suite is then recorded
    whole and the report says so."""
    words = [os.path.basename(w) for w in cmd]
    if words and words[0] == "bun" and "test" in words:
        out = os.path.join(scratch, "bun-junit.xml")
        i = words.index("test") + 1
        return cmd[:i] + ["--reporter=junit", "--reporter-outfile=" + out] + cmd[i:], ("junit", lambda t0: read_junit([out]))
    if "pytest" in words:
        out = os.path.join(scratch, "pytest-junit.xml")
        return cmd + ["--junitxml=" + out], ("junit", lambda t0: read_junit([out]))
    if len(words) > 1 and words[0] == "dotnet" and words[1] == "test":
        out = os.path.join(scratch, "dotnet.trx")
        return cmd + ["--logger", "trx;LogFileName=" + out], ("trx", lambda t0: read_trx(out))
    if words and words[0] == "mvn":
        # Surefire writes its XML reports whatever the command says; read the ones this run wrote,
        # limited to the classes its -Dtest named, since another lane's mvn may share the tree.
        named = {c.strip() for w in cmd if w.startswith("-Dtest=") for c in w[len("-Dtest="):].split(",") if c.strip()}
        return cmd, ("surefire", lambda t0: read_surefire(t0, named))
    return cmd, None


def read_junit(paths):
    cases = []
    for p in paths:
        if not os.path.exists(p):
            continue
        for tc in ET.parse(p).getroot().iter("testcase"):
            where = tc.get("file") or tc.get("classname") or ""
            cases.append({"name": (where + "::" if where else "") + (tc.get("name") or ""),
                          "wall_s": round(float(tc.get("time") or 0), 4)})
    return cases


def trx_seconds(text):
    h, m, s = text.split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def read_trx(path):
    if not os.path.exists(path):
        return []
    cases = []
    for el in ET.parse(path).getroot().iter():
        if el.tag.endswith("UnitTestResult"):
            d = el.get("duration")
            cases.append({"name": el.get("testName") or "", "wall_s": round(trx_seconds(d), 4) if d else 0.0})
    return cases


def read_surefire(t0, named=frozenset()):
    cases = []
    for p in sorted(glob.glob("**/target/surefire-reports/TEST-*.xml", recursive=True)):
        cls_of_file = os.path.basename(p)[len("TEST-"):-len(".xml")]
        if named and cls_of_file not in named and cls_of_file.rsplit(".", 1)[-1] not in named:
            continue  # surefire names each report TEST-<class>.xml; skip the unnamed unparsed
        if os.path.getmtime(p) < t0:
            continue  # left over from an earlier build of this checkout
        module = p.split(os.sep + "target" + os.sep)[0]
        for tc in ET.parse(p).getroot().iter("testcase"):
            cls = tc.get("classname") or ""
            if named and cls not in named and cls.rsplit(".", 1)[-1] not in named:
                continue  # written by another mvn running in the same tree
            cases.append({"name": "%s/%s::%s" % (module, tc.get("classname") or "", tc.get("name") or ""),
                          "wall_s": round(float(tc.get("time") or 0), 4)})
    return cases


def peak_rss_mib(ru):
    # ru_maxrss is KiB on Linux, bytes on macOS.
    return round(ru.ru_maxrss / (1024 * 1024 if sys.platform == "darwin" else 1024), 1)


def run_child(cmd):
    """Run cmd with inherited stdio; return (exit status, wall seconds, rusage or None)."""
    t = time.monotonic()
    try:
        child = subprocess.Popen(cmd)
    except OSError as e:
        warn("cannot run %s: %s" % (cmd[0], e))
        return 127, 0.0, None
    # Pass SIGTERM on to the runner and keep waiting for it, so a cancelled job stops the runner
    # and never leaves it behind. Ctrl-C already reaches the runner from the terminal; forwarding
    # it too would send a second SIGINT, which many runners take as "abort without cleanup".
    def forward(sig, _frame):
        if sig == signal.SIGTERM:
            with contextlib.suppress(OSError):
                os.kill(child.pid, sig)
    old = {s: signal.signal(s, forward) for s in (signal.SIGINT, signal.SIGTERM)}
    try:
        while True:
            try:
                _, status, ru = os.wait4(child.pid, 0)
                break
            except InterruptedError:
                continue
    finally:
        for s, h in old.items():
            signal.signal(s, h)
    wall = time.monotonic() - t
    code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)
    return code, wall, ru


def git_commit():
    sha = os.environ.get("GITHUB_SHA")
    if sha:
        return sha
    try:
        return subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True,
                              text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def machine():
    env = os.environ
    kind = env.get("RUNNER_ENVIRONMENT") or ("ci" if env.get("CI") else "local")
    cpus = os.cpu_count() or 0
    mem = 0
    cpu_model = platform.processor() or ""
    with contextlib.suppress(OSError):
        for line in open("/proc/meminfo"):
            if line.startswith("MemTotal:"):
                mem = int(line.split()[1]) // 1024
                break
    with contextlib.suppress(OSError):
        for line in open("/proc/cpuinfo"):
            if line.startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break
    name = env.get("MO_METRICS_MACHINE") or env.get("RUNNER_NAME") or platform.node()
    # The comparability key. A GitHub-hosted runner's NAME changes every run while its class
    # does not, so hosted runs are keyed by the class; any other runner by its own name.
    if env.get("MO_METRICS_MACHINE"):
        cls = env["MO_METRICS_MACHINE"]
    elif kind == "github-hosted":
        cls = "github-hosted %s/%s %dcpu" % (env.get("RUNNER_OS", platform.system()), env.get("RUNNER_ARCH", platform.machine()), cpus)
    else:
        cls = name
    return {"class": cls, "name": name, "kind": kind, "os": platform.system(), "arch": platform.machine(),
            "cpus": cpus, "cpu_model": cpu_model, "mem_total_mib": mem}


def ci_context():
    env = os.environ
    if not env.get("GITHUB_RUN_ID"):
        return None
    return {"workflow": env.get("GITHUB_WORKFLOW"), "job": env.get("GITHUB_JOB"), "run_id": env.get("GITHUB_RUN_ID"),
            "run_attempt": env.get("GITHUB_RUN_ATTEMPT"), "ref": env.get("GITHUB_REF_NAME"),
            "event": env.get("GITHUB_EVENT_NAME"), "lane": env.get("MO_METRICS_LANE")}


@contextlib.contextmanager
def locked(path):
    # The full ci-local run measures several lanes at once into one report.
    with open(path, "a") as fh:
        try:
            import fcntl
            fcntl.flock(fh, fcntl.LOCK_EX)
        except ImportError:
            pass
        yield


def add_suite(out_dir, suite):
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, REPORT_NAME)
    # Hidden, so upload-artifact leaves it out; kept, since removing it would let a writer
    # that already holds the old one race a writer that just made a new one.
    with locked(os.path.join(out_dir, ".conformance-metrics.lock")):
        report = None
        if os.path.exists(path):
            with contextlib.suppress(ValueError, OSError):
                with open(path) as fh:
                    report = json.load(fh)
        commit, ci = git_commit(), ci_context()

        def run_key(c, ctx):
            return c, (ctx or {}).get("run_id"), (ctx or {}).get("run_attempt")
        if (not isinstance(report, dict) or report.get("schema") != SCHEMA
                or run_key(report.get("commit"), report.get("ci")) != run_key(commit, ci)):
            # A report left by another commit or CI run is replaced, never merged into.
            report = {"schema": SCHEMA, "commit": commit, "date": suite["started"],
                      "machine": machine(), "ci": ci, "suites": []}
        report["suites"] = [s for s in report["suites"] if (s["port"], s["suite"]) != (suite["port"], suite["suite"])]
        report["suites"].append(suite)
        tmp = path + ".tmp"
        with open(tmp, "w") as fh:
            json.dump(report, fh, indent=1)
            fh.write("\n")
        os.replace(tmp, path)


def cmd_measure(a):
    cmd = a.command[1:] if a.command[:1] == ["--"] else a.command
    if not cmd:
        warn("measure: no command given")
        return 2
    scratch = None
    reader = None
    run = cmd
    try:
        scratch = tempfile.mkdtemp(prefix="conf-metrics.", dir=os.environ.get("DEV_SCRATCH") or None)
        run, reader = plan_cases(cmd, scratch)
    except Exception as e:  # noqa: BLE001 — recording must never cost the run
        warn("per-test reporter not added (%s); timing the suite only" % e)
        run, reader = cmd, None
    started = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()
    t0 = time.time() - 1  # mtime granularity
    code, wall, ru = run_child(run)
    try:
        suite = {"port": a.port, "suite": a.suite, "command": " ".join(cmd), "cwd": os.path.relpath(os.getcwd(), REPO),
                 "started": started, "exit_code": code, "wall_s": round(wall, 2),
                 "cpu_s": round(ru.ru_utime + ru.ru_stime, 2) if ru else None,
                 "peak_rss_mib": peak_rss_mib(ru) if ru else None,
                 "cases_source": None, "cases": None,
                 "cases_note": "the runner does not expose per-test time; recorded per suite"}
        if reader:
            source, read = reader
            try:
                cases = read(t0)
                suite.update(cases_source=source, cases=cases, cases_note=None)
                if not cases:
                    suite["cases_note"] = "the runner wrote no per-test report"
            except Exception as e:  # noqa: BLE001
                suite["cases_note"] = "per-test report unreadable: %s" % e
        add_suite(a.out, suite)
    except Exception as e:  # noqa: BLE001
        warn("not recorded (%s); the run's own result stands" % e)
    finally:
        if scratch:
            shutil.rmtree(scratch, ignore_errors=True)
    return code


# ── compare ──────────────────────────────────────────────────────────────────

def load_run(target):
    """One run from a report file, or every report under a directory merged."""
    p = Path(target)
    files = sorted(p.rglob("*.json")) if p.is_dir() else [p]
    reports = []
    for f in files:
        with contextlib.suppress(ValueError, OSError):
            r = json.loads(f.read_text())
            if isinstance(r, dict) and r.get("schema") == SCHEMA:
                reports.append(r)
    if not reports:
        raise SystemExit("no %s report in %s" % (SCHEMA, target))
    suites = {}
    for r in reports:
        for s in r["suites"]:
            suites[(s["port"], s["suite"])] = dict(s, machine=r["machine"]["class"])
    commits = sorted({r["commit"][:9] for r in reports})
    dates = sorted(r["date"] for r in reports)
    machines = sorted({r["machine"]["class"] for r in reports})
    return {"label": "%s %s" % ("+".join(commits), dates[0][:10]), "date": dates[0], "suites": suites, "machines": machines}


def pct(old, new):
    if old is None or new is None or old == 0:
        return ""
    return " (%+.0f%%)" % ((new - old) * 100.0 / old)


def cell(cur, prev, key, fmt):
    if cur is None:
        return "—"
    v = cur.get(key)
    if v is None:
        return "n/a"
    text = fmt % v
    if cur.get("exit_code"):
        text += " FAILED"
    elif prev is not None and prev.get("suites") != cur.get("suites"):
        text += " *"  # a port total over a different set of suites is not comparable
    elif prev is not None and not prev.get("exit_code"):
        text += pct(prev.get(key), v)
    return text


def port_total(run, port):
    ss = [s for (p, _), s in run["suites"].items() if p == port]
    if not ss:
        return None
    rss = [s["peak_rss_mib"] for s in ss if s.get("peak_rss_mib") is not None]
    return {"wall_s": round(sum(s["wall_s"] for s in ss), 2), "peak_rss_mib": max(rss) if rss else None,
            "exit_code": max(s["exit_code"] for s in ss), "suites": sorted(s["suite"] for s in ss)}


def compare(runs, cases_n=0, out=sys.stdout):
    w = out.write
    w("# Conformance run times and memory\n\n")
    for i, r in enumerate(runs, 1):
        w("- run %d: %s on %s\n" % (i, r["label"], ", ".join(r["machines"])))
    classes = {m for r in runs for m in r["machines"]}
    if len(classes) > 1:
        w("\n> The runs were on different machines (%s). A change between them measures the machine as\n"
          "> much as the code: compare runs of one machine class.\n" % "; ".join(sorted(classes)))
    keys = sorted({k for r in runs for k in r["suites"]}, key=lambda k: (PORTS.index(k[0]) if k[0] in PORTS else 99, k))
    head = ["port", "suite"] + ["wall s #%d" % i for i in range(1, len(runs) + 1)] + ["peak RSS MiB #%d" % i for i in range(1, len(runs) + 1)]
    w("\nWall time and peak RSS per run; (±%) is the change from the run before it.\n\n")
    w("| " + " | ".join(head) + " |\n|" + "---|" * len(head) + "\n")

    def row(port, suite, get):
        vals = [get(r) for r in runs]
        walls = [cell(v, vals[i - 1] if i else None, "wall_s", "%.1f") for i, v in enumerate(vals)]
        rss = [cell(v, vals[i - 1] if i else None, "peak_rss_mib", "%.0f") for i, v in enumerate(vals)]
        w("| " + " | ".join([port, suite] + walls + rss) + " |\n")

    for port in PORTS + sorted({k[0] for k in keys} - set(PORTS)):
        row("**%s**" % port, "**all suites**", lambda r, p=port: port_total(r, p))
        for k in [k for k in keys if k[0] == port]:
            row(port, k[1], lambda r, k=k: r["suites"].get(k))
    w("\nA port total sums its suites' wall time and takes their largest peak RSS. — means the run\n"
      "recorded no such suite; FAILED means the suite failed, so its time is not compared; * marks a\n"
      "port total over a different set of suites from the run before, which is not compared either.\n")
    if cases_n and len(runs) > 1:
        first, last = runs[0], runs[-1]
        moves = []
        for k, s in last["suites"].items():
            before = first["suites"].get(k)
            if not before or not s.get("cases") or not before.get("cases"):
                continue
            old = {c["name"]: c["wall_s"] for c in before["cases"]}
            for c in s["cases"]:
                if c["name"] in old:
                    moves.append((c["wall_s"] - old[c["name"]], k, c["name"], old[c["name"]], c["wall_s"]))
        moves.sort(key=lambda m: -abs(m[0]))
        w("\n## Largest per-test changes, run 1 to run %d\n\n| port | suite | test | s #1 | s #%d | change s |\n|---|---|---|---|---|---|\n" % (len(runs), len(runs)))
        for d, k, name, a, b in moves[:cases_n]:
            w("| %s | %s | %s | %.3f | %.3f | %+.3f |\n" % (k[0], k[1], name.replace("|", "\\|"), a, b, d))
        recorded = {q for q, _ in last["suites"]}
        missing = [p for p in PORTS if p in recorded and not any(s.get("cases") for (q, _), s in last["suites"].items() if q == p)]
        if missing:
            w("\nNo per-test times for: %s (recorded per suite only).\n" % ", ".join(missing))


def cmd_compare(a):
    runs = sorted((load_run(t) for t in a.reports), key=lambda r: r["date"])
    compare(runs, a.cases)
    return 0


# ── fetch ────────────────────────────────────────────────────────────────────

def cmd_fetch(a):
    if not shutil.which("gh"):
        warn("fetch needs the GitHub CLI (gh)")
        return 2
    listed = subprocess.run(["gh", "run", "list", "--workflow", a.workflow, "--branch", a.branch, "--status", "completed",
                             "--limit", str(a.limit), "--json", "databaseId,createdAt"], capture_output=True, text=True)
    if listed.returncode:
        warn(listed.stderr.strip())
        return listed.returncode
    got = 0
    for run in json.loads(listed.stdout or "[]"):
        dest = os.path.join(a.out, "%s-%s" % (run["createdAt"][:10], run["databaseId"]))
        if os.path.isdir(dest) and os.listdir(dest):
            got += 1
            continue
        r = subprocess.run(["gh", "run", "download", str(run["databaseId"]), "--pattern", "conformance-metrics-*", "--dir", dest],
                           capture_output=True, text=True)
        if r.returncode:
            shutil.rmtree(dest, ignore_errors=True)
            print("run %s: no conformance-metrics artifact (%s)" % (run["databaseId"], r.stderr.strip() or "expired or absent"))
        else:
            got += 1
            print("run %s: %s" % (run["databaseId"], dest))
    print("%d run(s) with metrics under %s" % (got, a.out))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd")
    m = sub.add_parser("measure", help="run one conformance runner and record it")
    m.add_argument("--out", required=True)
    m.add_argument("--port", required=True)
    m.add_argument("--suite", required=True)
    m.add_argument("command", nargs=argparse.REMAINDER)
    c = sub.add_parser("compare", help="one table of two or more runs")
    c.add_argument("reports", nargs="+", help="a report file, or a directory holding one run's reports")
    c.add_argument("--cases", type=int, default=0, metavar="N", help="also list the N largest per-test changes")
    f = sub.add_parser("fetch", help="download recent runs' metrics artifacts with gh")
    f.add_argument("--out", required=True)
    f.add_argument("--workflow", default="conformance.yml")
    f.add_argument("--branch", default="main")
    f.add_argument("--limit", type=int, default=10)
    a = ap.parse_args(argv)
    if a.cmd == "measure":
        return cmd_measure(a)
    if a.cmd == "compare":
        return cmd_compare(a)
    if a.cmd == "fetch":
        return cmd_fetch(a)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
