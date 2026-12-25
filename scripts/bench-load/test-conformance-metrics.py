#!/usr/bin/env python3
"""Tests for conformance_metrics.py: the recorder keeps the runner's exit status whatever happens
to the recording, captures wall time, peak RSS and per-test times, and compare prints every port.

Fake runners stand in for bun, pytest, dotnet and cargo (small scripts on PATH that write the
report each real runner writes), so the test needs only python3 and runs in about a second. The
gates lane runs it (scripts/ci-local.sh, "conformance metrics recorder").

usage: python3 scripts/bench-load/test-conformance-metrics.py
"""
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "conformance_metrics.py"
sys.path.insert(0, str(HERE))
import conformance_metrics as cm  # noqa: E402

JUNIT = """<?xml version="1.0"?><testsuites><testsuite name="s">
<testcase classname="corpus" name="fixture-a" time="0.25" file="test/x.test.ts"/>
<testcase classname="corpus" name="fixture-b" time="1.5"/></testsuite></testsuites>"""
TRX = """<?xml version="1.0"?><TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
<Results><UnitTestResult testName="Corpus(fixture-a)" duration="00:00:01.2500000" outcome="Passed"/></Results></TestRun>"""


def fake(bindir, name, body):
    p = Path(bindir) / name
    p.write_text("#!%s\n%s" % (sys.executable, textwrap.dedent(body)))
    p.chmod(p.stat().st_mode | stat.S_IEXEC)


class Recorder(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.bin = os.path.join(self.tmp.name, "bin")
        self.out = os.path.join(self.tmp.name, "out")
        os.mkdir(self.bin)
        # Each fake writes the per-test report its real runner writes, to the path it was handed.
        fake(self.bin, "bun", """
            import sys
            out = [a.split("=", 1)[1] for a in sys.argv if a.startswith("--reporter-outfile=")][0]
            open(out, "w").write(%r)
            sys.exit(int(sys.argv[-1]))
        """ % JUNIT)
        fake(self.bin, "pytest", """
            import sys
            out = [a.split("=", 1)[1] for a in sys.argv if a.startswith("--junitxml=")][0]
            open(out, "w").write(%r)
            x = bytearray(64 * 1024 * 1024)  # a peak RSS the report must see
        """ % JUNIT)
        fake(self.bin, "dotnet", """
            import sys
            i = sys.argv.index("--logger")
            open(sys.argv[i + 1].split("LogFileName=", 1)[1], "w").write(%r)
        """ % TRX)
        fake(self.bin, "cargo", "import sys; sys.exit(0)\n")
        self.env = dict(os.environ, PATH=self.bin + os.pathsep + os.environ["PATH"])
        for k in ("CI", "GITHUB_ACTIONS", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "RUNNER_ENVIRONMENT", "RUNNER_NAME",
                  "MO_METRICS_MACHINE"):
            self.env.pop(k, None)

    def tearDown(self):
        self.tmp.cleanup()

    def measure(self, port, suite, *cmd, out=None):
        return subprocess.run([sys.executable, "-I", str(SCRIPT), "measure", "--out", out or self.out,
                               "--port", port, "--suite", suite, "--", *cmd],
                              env=self.env, capture_output=True, text=True)

    def report(self):
        return json.loads(Path(self.out, cm.REPORT_NAME).read_text())

    def test_records_every_runner_into_one_report(self):
        for args in (("typescript", "render", "bun", "test", "0"), ("python", "pytest", "pytest", "tests/"),
                     ("csharp", "render", "dotnet", "test", "X.csproj"), ("rust", "cargo-test", "cargo", "test")):
            self.assertEqual(self.measure(*args).returncode, 0)
        r = self.report()
        self.assertEqual(r["schema"], cm.SCHEMA)
        for key in ("commit", "date", "machine"):
            self.assertTrue(r[key])
        self.assertEqual(r["machine"]["kind"], "local")
        s = {x["port"]: x for x in r["suites"]}
        self.assertEqual(set(s), {"typescript", "python", "csharp", "rust"})
        self.assertEqual([c["name"] for c in s["typescript"]["cases"]], ["test/x.test.ts::fixture-a", "corpus::fixture-b"])
        self.assertEqual(s["python"]["cases_source"], "junit")
        self.assertGreater(s["python"]["peak_rss_mib"], 60)
        self.assertEqual(s["csharp"]["cases"], [{"name": "Corpus(fixture-a)", "wall_s": 1.25}])
        self.assertIsNone(s["rust"]["cases"])
        self.assertIn("per suite", s["rust"]["cases_note"])
        self.assertGreaterEqual(s["rust"]["wall_s"], 0)

    def test_a_report_from_another_commit_is_replaced_not_merged(self):
        os.makedirs(self.out)
        Path(self.out, cm.REPORT_NAME).write_text(json.dumps(
            {"schema": cm.SCHEMA, "commit": "0" * 40, "date": "2020-01-01T00:00:00+00:00", "machine": {},
             "ci": None, "suites": [{"port": "python", "suite": "pytest"}]}))
        self.assertEqual(self.measure("rust", "cargo-test", "cargo", "test").returncode, 0)
        r = self.report()
        self.assertNotEqual(r["commit"], "0" * 40)
        self.assertEqual([s["suite"] for s in r["suites"]], ["cargo-test"])

    def test_keeps_the_runners_exit_status(self):
        p = self.measure("typescript", "render", "bun", "test", "3")
        self.assertEqual(p.returncode, 3)
        self.assertEqual(self.report()["suites"][0]["exit_code"], 3)

    def test_a_recording_failure_never_changes_the_status(self):
        blocker = os.path.join(self.tmp.name, "a-file")
        Path(blocker).write_text("")
        self.assertEqual(self.measure("typescript", "render", "bun", "test", "0", out=blocker).returncode, 0)
        p = self.measure("typescript", "render", "bun", "test", "1", out=blocker)
        self.assertEqual(p.returncode, 1)
        self.assertIn("not recorded", p.stderr)

    def test_a_missing_runner_exits_127(self):
        self.assertEqual(self.measure("rust", "x", "no-such-runner-here").returncode, 127)


def run_of(commit, date, machine, suites):
    return {"schema": cm.SCHEMA, "commit": commit, "date": date, "machine": {"class": machine},
            "suites": [dict(port=p, suite=s, wall_s=w, peak_rss_mib=m, exit_code=e,
                            cases=[{"name": "f", "wall_s": w}]) for p, s, w, m, e in suites]}


class Compare(unittest.TestCase):
    def test_one_table_every_port_with_the_change(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = Path(d, "a"), Path(d, "b")
            (a / "ts").mkdir(parents=True)
            (a / "py").mkdir()
            b.mkdir()
            # Run a is two CI jobs' reports in one directory; run b is one file.
            (a / "ts" / cm.REPORT_NAME).write_text(json.dumps(run_of("aaaaaaaaaaaa", "2026-01-01T00:00:00+00:00", "m1",
                                                                     [("typescript", "render", 10.0, 100.0, 0)])))
            (a / "py" / cm.REPORT_NAME).write_text(json.dumps(run_of("aaaaaaaaaaaa", "2026-01-01T00:05:00+00:00", "m1",
                                                                     [("python", "pytest", 40.0, 200.0, 0)])))
            (b / cm.REPORT_NAME).write_text(json.dumps(run_of("bbbbbbbbbbbb", "2026-01-02T00:00:00+00:00", "m2",
                                                              [("typescript", "render", 15.0, 90.0, 0), ("typescript", "cli", 5.0, 50.0, 0),
                                                               ("python", "pytest", 41.0, 210.0, 1)])))
            buf = io.StringIO()
            cm.compare([cm.load_run(str(a)), cm.load_run(str(b))], cases_n=5, out=buf)
            text = buf.getvalue()
        for port in cm.PORTS:
            self.assertIn("| **%s** |" % port, text)
        self.assertIn("| typescript | render | 10.0 | 15.0 (+50%) | 100 | 90 (-10%) |", text)
        self.assertIn("41.0 FAILED", text)
        self.assertIn("| **typescript** | **all suites** | 10.0 | 20.0 * |", text)  # suite sets differ
        self.assertIn("different machines", text)
        self.assertIn("| **rust** | **all suites** | — | — | — | — |", text)
        self.assertIn("| typescript | render | f | 10.000 | 15.000 | +5.000 |", text)


if __name__ == "__main__":
    unittest.main(verbosity=1)
