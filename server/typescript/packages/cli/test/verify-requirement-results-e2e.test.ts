import { describe, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runGen } from "@metaobjectsdev/codegen-ts";
import { requirementTests } from "@metaobjectsdev/codegen-ts";
import { MetaDataLoader } from "@metaobjectsdev/metadata";
import { verifyCommand } from "../src/commands/verify.js";

const MODEL_YAML = `metadata:
  package: acme::shop
  children:
    - object.entity:
        name: Order
        children:
          - field.uuid: { name: id }
          - field.string: { name: email }
          - identity.primary: { name: pk, fields: [id] }
    - object.entity:
        name: Customer
        children:
          - field.uuid: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - requirement.functional:
        name: parent
        level: 3
        status: live
        statement: Shop handles orders and customers.
        counterexample: Shop does not handle them.
        children:
          - requirement.functional:
              name: reqA
              level: 4
              status: live
              statement: Orders are recorded.
              counterexample: An order is lost.
              implementedBy: [Order]
          - requirement.functional:
              name: reqB
              level: 4
              status: live
              statement: Customers are recorded.
              counterexample: A customer is lost.
              implementedBy: [Customer]
          - requirement.functional:
              name: reqC
              level: 5
              status: live
              statement: Order email is kept.
              counterexample: Order email is dropped.
              implementedBy: [Order.email]
          - requirement.functional:
              name: reqD
              level: 4
              status: planned
              statement: Refunds are planned.
              counterexample: Refund fails.
          - requirement.functional:
              name: reqE
              level: 4
              status: live
              statement: Unlinked live requirement.
              counterexample: Unlinked rule fails.
`;

function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; out: string }> {
  const lines: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origWarn = console.warn;
  console.log = (...a: unknown[]) => lines.push(a.map(String).join(" "));
  console.error = (...a: unknown[]) => lines.push(a.map(String).join(" "));
  console.warn = (...a: unknown[]) => lines.push(a.map(String).join(" "));
  return fn()
    .then((result) => ({ result, out: lines.join("\n") }))
    .finally(() => {
      console.log = origLog;
      console.error = origErr;
      console.warn = origWarn;
    });
}

describe("meta verify --requirement-results (real bun test JUnit XML)", () => {
  test("reads real bun test JUnit XML, distinguishes untouched stubs vs failures, and enforces --require-verified", async () => {
    const dir = mkdtempSync(join(process.env.DEV_SCRATCH || tmpdir(), "mo-req-e2e-"));
    try {
      mkdirSync(join(dir, "metaobjects"), { recursive: true });
      mkdirSync(join(dir, ".metaobjects"), { recursive: true });
      writeFileSync(join(dir, "metaobjects", "meta.shop.yaml"), MODEL_YAML);
      writeFileSync(
        join(dir, ".metaobjects", "config.json"),
        JSON.stringify({ schema_version: 1, sources: [{ path: "metaobjects" }] }, null, 2),
      );

      // 1. Generate requirement test stubs with the real generator (writes hash manifest).
      const loaded = await MetaDataLoader.fromDirectory(join(dir, "metaobjects"), { strict: true });
      expect(loaded.errors).toEqual([]);
      const outDir = join(dir, "generated");
      await runGen({
        metadata: loaded.root,
        projectRoot: dir,
        config: {
          outDir,
          generators: [requirementTests({ framework: "bun", warnUncovered: false })],
        },
      });

      // Verify generated stubs carry full identity with package.
      const stubAPath = join(outDir, "requirements", "parent.reqA.object.entity.test.ts");
      const stubCPath = join(outDir, "requirements", "parent.reqC.field.string.test.ts");
      const stubAText = readFileSync(stubAPath, "utf8");
      expect(stubAText).toContain('test("acme::shop::parent.reqA [object.entity]"');

      // Fill reqA (passing) and reqC (failing assertion); leave reqB and reqE untouched!
      writeFileSync(
        stubAPath,
        stubAText.replace(/expect\.unreachable\([\s\S]*?\);/, "expect(1).toBe(1);"),
      );
      const stubCText = readFileSync(stubCPath, "utf8");
      writeFileSync(
        stubCPath,
        stubCText.replace(/expect\.unreachable\([\s\S]*?\);/, "expect(1).toBe(2);"),
      );

      // 2. Without results file: reports "verified: not measured (2 untouched stubs)" and exits 0.
      const noRes = await captureLogs(() => verifyCommand(["--templates"], dir));
      expect(noRes.result).toBe(0);
      expect(noRes.out).toContain("5 live: 3 linked, verified: not measured (2 untouched stubs)");

      // 3. Run real `bun test --reporter=junit` on the generated stubs.
      const junitPath = join(dir, "results.xml");
      const bunRun = spawnSync(
        "bun",
        ["test", join(outDir, "requirements"), "--reporter=junit", `--reporter-outfile=${junitPath}`],
        { cwd: dir, encoding: "utf8" },
      );
      expect(bunRun.status).toBe(1); // reqB, reqC, reqE fail

      // 4. `meta verify --requirement-results results.xml`: warns and exits 0.
      const withRes = await captureLogs(() =>
        verifyCommand(["--templates", "--requirement-results", junitPath], dir),
      );
      expect(withRes.result).toBe(0);
      expect(withRes.out).toContain(
        "5 live: 3 linked, 1 verified, 3 not verified (2 untouched stubs, 1 failed)",
      );
      expect(withRes.out).toContain("WARN_REQUIREMENT_LIVE_NOT_VERIFIED");

      // 5. `--require-verified`: exits 1.
      const strictRes = await captureLogs(() =>
        verifyCommand(["--templates", "--requirement-results", junitPath, "--require-verified"], dir),
      );
      expect(strictRes.result).toBe(1);
      expect(strictRes.out).toContain("WARN_REQUIREMENT_LIVE_NOT_VERIFIED");

      // 6. Missing or invalid JUnit XML file: exits 1 and names the file.
      const missingRes = await captureLogs(() =>
        verifyCommand(["--templates", "--requirement-results", "no-such-results.xml"], dir),
      );
      expect(missingRes.result).toBe(1);
      expect(missingRes.out).toContain("no-such-results.xml");

      writeFileSync(join(dir, "bad.xml"), "not junit xml");
      const badRes = await captureLogs(() =>
        verifyCommand(["--templates", "--requirement-results", "bad.xml"], dir),
      );
      expect(badRes.result).toBe(1);
      expect(badRes.out).toContain("bad.xml");

      // 7. `verify.requirements.verified: "required"` in config with no results file -> exits 1.
      writeFileSync(
        join(dir, ".metaobjects", "config.json"),
        JSON.stringify(
          {
            schema_version: 1,
            sources: [{ path: "metaobjects" }],
            verify: { requirements: { verified: "required" } },
          },
          null,
          2,
        ),
      );
      const cfgStrict = await captureLogs(() => verifyCommand(["--templates"], dir));
      expect(cfgStrict.result).toBe(1);
      expect(cfgStrict.out).toContain("WARN_REQUIREMENT_LIVE_NOT_VERIFIED");

      // 8. Make all live tests pass, re-run bun test --reporter=junit, re-run verify -> exits 0!
      for (const rel of [
        "parent.reqB.object.entity.test.ts",
        "parent.reqC.field.string.test.ts",
        "parent.reqE.test.ts",
      ]) {
        const p = join(outDir, "requirements", rel);
        const txt = readFileSync(p, "utf8");
        writeFileSync(
          p,
          txt
            .replace(/expect\.unreachable\([\s\S]*?\);/, "expect(1).toBe(1);")
            .replace("expect(1).toBe(2);", "expect(1).toBe(1);"),
        );
      }
      const bunPass = spawnSync(
        "bun",
        ["test", join(outDir, "requirements"), "--reporter=junit", `--reporter-outfile=${junitPath}`],
        { cwd: dir, encoding: "utf8" },
      );
      expect(bunPass.status).toBe(0);

      const allPass = await captureLogs(() =>
        verifyCommand(["--templates", "--requirement-results", resolve(junitPath)], dir),
      );
      expect(allPass.result).toBe(0);
      expect(allPass.out).toContain("5 live: 3 linked, 4 verified");
      expect(allPass.out).not.toContain("WARN_REQUIREMENT_LIVE_NOT_VERIFIED");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
