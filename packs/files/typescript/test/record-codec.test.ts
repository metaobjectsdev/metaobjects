import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import ts from "typescript";
import { composeRegistry, coreProviders, MetaDataLoader, ParseError, type MetaRoot } from "@metaobjectsdev/metadata";
import { runGen } from "@metaobjectsdev/codegen-ts";
import type { OutputLayout } from "@metaobjectsdev/codegen-ts/engine";
import { jsonSchemaFile } from "@metaobjectsdev/codegen-ts/generators";
import { filesProvider, FilesCodecError, recordCodecFile, type RecordCodecFileOptions } from "../src/index.js";
import { SQL_EXPR_DEFAULTS } from "../src/record-codec-emit.js";

const FIXTURES = join(import.meta.dir, "fixtures");
const GOLDENS = join(FIXTURES, "golden");
const UPDATE_GOLDENS = process.env["UPDATE_GOLDENS"] === "1";

const REGISTRY = composeRegistry([...coreProviders, filesProvider]);

async function loadMetaJson(content: string): Promise<MetaRoot> {
  const res = await MetaDataLoader.fromString(content, "json", { registry: REGISTRY, strict: true });
  if (res.errors.length > 0 || !res.root) {
    throw new Error(
      `MetaDataLoader failed: ${res.errors.map((e) => `${e instanceof ParseError ? e.code : "ERR"}: ${e.message}`).join("; ")}`,
    );
  }
  return res.root;
}

function readTree(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      Object.assign(out, readTree(full, base));
    } else {
      out[relative(base, full).replace(/\\/g, "/")] = readFileSync(full, "utf8");
    }
  }
  return out;
}

async function emitCodecs(
  root: MetaRoot,
  opts: RecordCodecFileOptions = {},
  outputLayout: OutputLayout = "flat",
): Promise<{ dir: string; files: Record<string, string>; cleanup: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "mo-pack-files-"));
  await runGen({
    metadata: root,
    config: {
      outDir: dir,
      outputLayout,
      generators: [recordCodecFile(opts)],
    },
  });
  return {
    dir,
    files: readTree(dir),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function assertZeroExternalImports(files: Record<string, string>): void {
  const importRe = /^\s*(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/gm;
  for (const [path, content] of Object.entries(files)) {
    for (const match of content.matchAll(importRe)) {
      const spec = match[1] ?? "";
      if (!spec.startsWith("./") && !spec.startsWith("../")) {
        throw new Error(`Emitted file ${path} imports external module "${spec}"`);
      }
    }
  }
}

function assertTypeScriptCompiles(
  dir: string,
  files: Record<string, string>,
  compilerOptions: ts.CompilerOptions,
): void {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) {
    writeFileSync(pkgPath, JSON.stringify({ type: "module" }) + "\n", "utf8");
  }
  const filePaths = Object.keys(files)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(dir, f));
  const program = ts.createProgram(filePaths, compilerOptions);
  const diags = ts.getPreEmitDiagnostics(program);
  if (diags.length > 0) {
    const formatted = diags
      .map((d) => {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
        if (!d.file || d.start === undefined) return msg;
        const pos = d.file.getLineAndCharacterOfPosition(d.start);
        return `${relative(dir, d.file.fileName)}:${pos.line + 1}:${pos.character + 1} - TS${d.code}: ${msg}`;
      })
      .join("\n");
    throw new Error(`TypeScript compile failed:\n${formatted}`);
  }
}

const PERMISSIVE_TS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  noEmit: true,
  types: [],
};

const STRICT_TSC_INIT: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  noEmit: true,
  types: [],
};

function assertMatchesGolden(name: string, files: Record<string, string>): void {
  const goldenDir = join(GOLDENS, name);
  if (UPDATE_GOLDENS) {
    rmSync(goldenDir, { recursive: true, force: true });
    for (const [rel, content] of Object.entries(files)) {
      const target = join(goldenDir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
    return;
  }
  const expected = readTree(goldenDir);
  expect(Object.keys(files).sort()).toEqual(Object.keys(expected).sort());
  for (const [rel, content] of Object.entries(expected)) {
    expect(files[rel]).toBe(content);
  }
}

describe("recordCodecFile golden + runtime conformance", () => {
  test("fleet-ledger: TPH JSONL with @fileKey, @fileFormat unixSeconds, skipUnknownVariants, rest reassembly", async () => {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, "fleet-ledger/meta.json"), "utf8"));
    const emitted = await emitCodecs(root);
    try {
      assertZeroExternalImports(emitted.files);
      assertTypeScriptCompiles(emitted.dir, emitted.files, PERMISSIVE_TS);
      assertTypeScriptCompiles(emitted.dir, emitted.files, STRICT_TSC_INIT);
      assertMatchesGolden("fleet-ledger", emitted.files);

      const mod = await import(pathToFileURL(join(emitted.dir, "FleetEvent.codec.ts")).href);
      const rt = await import(pathToFileURL(join(emitted.dir, "_codec.ts")).href);
      const sample = readFileSync(join(FIXTURES, "fleet-ledger/sample.jsonl"), "utf8");

      // Default decodeLines: unknown variant reported as issue, trailing partial line held in rest.
      const rDefault = rt.decodeLines(sample, mod.decodeFleetEvent);
      expect(rDefault.records).toHaveLength(3);
      expect(rDefault.records[0]).toEqual({
        version: 1,
        type: "task.dispatched",
        occurredAt: "2025-12-20T00:00:00Z",
        taskId: "t-101",
        branch: "fm/codec",
        note: null,
      });
      expect(rDefault.records[1]).toEqual({
        version: 1,
        type: "task.status",
        occurredAt: "2025-12-20T00:01:00Z",
        taskId: "t-101",
        state: "working",
        decisionKey: null,
      });
      expect(rDefault.records[2]).toEqual({
        version: 1,
        type: "task.status",
        occurredAt: "2025-12-20T00:04:00Z",
        taskId: "t-101",
        state: "done",
        decisionKey: "dec-42",
      });
      // Unknown fields dropped from decoded output.
      expect("extra_field" in rDefault.records[0]).toBe(false);
      // 3 issues: unknown variant line 4, bad enum line 5, malformed JSON line 7.
      expect(rDefault.issues.map((i: { line: number; code: string; path: string }) => [i.line, i.code, i.path])).toEqual([
        [4, "unknown_variant", "type"],
        [5, "bad_value", "state"],
        [7, "bad_json", ""],
      ]);
      expect(rDefault.rest).toBe('{"v":1,"type":"task.dispatched","ts":1766189100,"task":"t-102"');

      // skipUnknownVariants: true silently drops line 4 (unknown_variant).
      const rSkip = rt.decodeLines(sample, mod.decodeFleetEvent, { skipUnknownVariants: true });
      expect(rSkip.records).toHaveLength(3);
      expect(rSkip.issues.map((i: { line: number; code: string }) => [i.line, i.code])).toEqual([
        [5, "bad_value"],
        [7, "bad_json"],
      ]);

      // Chunk reassembly: append remainder of line 8 + newline to rSkip.rest.
      const completed = rt.decodeLines(rSkip.rest + ',"branch":"fm/next"}\n', mod.decodeFleetEvent);
      expect(completed.issues).toHaveLength(0);
      expect(completed.rest).toBe("");
      expect(completed.records).toEqual([
        {
          version: 1,
          type: "task.dispatched",
          occurredAt: "2025-12-20T00:05:00Z",
          taskId: "t-102",
          branch: "fm/next",
          note: null,
        },
      ]);

      // eof: true decodes trailing incomplete line as an issue rather than buffering in rest.
      const rEof = rt.decodeLines(rSkip.rest, mod.decodeFleetEvent, { eof: true });
      expect(rEof.rest).toBe("");
      expect(rEof.issues).toHaveLength(1);
      expect(rEof.issues[0].line).toBe(1);
      expect(rEof.issues[0].code).toBe("bad_json");

      // Encode: maps back to wire keys (v, ts, task, key), Unix seconds, top-level optional fields written as null.
      const encodedDispatched = mod.encodeFleetEvent(rDefault.records[0]);
      expect(encodedDispatched).toEqual({
        v: 1,
        type: "task.dispatched",
        ts: 1766188800,
        task: "t-101",
        branch: "fm/codec",
        note: null,
      });
      const encodedStatus = mod.encodeFleetEvent(rDefault.records[1]);
      expect(encodedStatus).toEqual({
        v: 1,
        type: "task.status",
        ts: 1766188860,
        task: "t-101",
        state: "working",
        key: null,
      });
      // Round-trip encoded JSON back through decodeFleetEvent.
      const rtDec = mod.decodeFleetEvent(encodedDispatched);
      expect(rtDec).toEqual({ ok: true, value: rDefault.records[0] });
    } finally {
      emitted.cleanup();
    }
  });

  test("idle-exit: flat key=value with onOff booleans, keys: snake_case, quoted string, comma array", async () => {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, "idle-exit/meta.json"), "utf8"));
    const emitted = await emitCodecs(root, { keys: "snake_case" });
    try {
      assertZeroExternalImports(emitted.files);
      assertTypeScriptCompiles(emitted.dir, emitted.files, PERMISSIVE_TS);
      assertTypeScriptCompiles(emitted.dir, emitted.files, STRICT_TSC_INIT);
      assertMatchesGolden("idle-exit", emitted.files);

      const mod = await import(pathToFileURL(join(emitted.dir, "IdleExitConfig.codec.ts")).href);
      const sample = readFileSync(join(FIXTURES, "idle-exit/sample.conf"), "utf8");

      const parsed = mod.parseIdleExitConfigKeyValue(sample);
      expect(parsed.ok).toBe(true);
      expect(parsed.issues).toEqual([]);
      expect(parsed.value).toEqual({
        workers: true,
        secondmates: false,
        graceSeconds: 180,
        label: "fleet primary",
        watchedQueues: ["alpha", "beta", "gamma"],
      });

      // Format back to key=value and re-parse cleanly.
      const formatted = mod.formatIdleExitConfigKeyValue(parsed.value);
      expect(formatted).toBe(
        [
          "workers=on",
          "secondmates=off",
          "grace_seconds=180",
          'label="fleet primary"',
          "watched_queues=alpha,beta,gamma",
          "",
        ].join("\n"),
      );
      const reparsed = mod.parseIdleExitConfigKeyValue(formatted);
      expect(reparsed).toEqual({ ok: true, value: parsed.value, issues: [] });

      // Bad value falls back to @default and reports issue naming the field path.
      const bad = mod.parseIdleExitConfigKeyValue("workers=maybe\ngrace_seconds=notanint\n");
      expect(bad.ok).toBe(false);
      expect(bad.value.workers).toBe(true);
      expect(bad.value.secondmates).toBe(false);
      expect(bad.value.graceSeconds).toBe(300);
      expect(bad.issues.map((i: { path: string }) => i.path)).toEqual(["workers", "grace_seconds"]);
    } finally {
      emitted.cleanup();
    }
  });

  test("rewrite keeps unknown keys, leaves absent optional fields out, and applies changes", async () => {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, "fleet-ledger/meta.json"), "utf8"));
    const emitted = await emitCodecs(root);
    try {
      const mod = await import(pathToFileURL(join(emitted.dir, "TaskDispatched.codec.ts")).href);

      const raw = {
        v: 1,
        type: "task.dispatched",
        ts: 1766188800,
        task: "t-101",
        branch: "fm/codec",
        extra_field: "kept",
        nested: { deep: [1, 2] },
      };
      // `note` is absent from the source: rewrite must not null-fill it.
      const rewritten = mod.rewriteTaskDispatched(raw, { branch: "fm/next" });
      expect(rewritten.ok).toBe(true);
      expect("note" in rewritten.value).toBe(false);
      expect(rewritten.value).toEqual({
        extra_field: "kept",
        nested: { deep: [1, 2] },
        v: 1,
        type: "task.dispatched",
        ts: 1766188800,
        task: "t-101",
        branch: "fm/next",
      });
      // The rewritten record still decodes, with the unknown members untouched beside the typed ones.
      expect(mod.decodeTaskDispatched(rewritten.value)).toEqual({
        ok: true,
        value: { version: 1, type: "task.dispatched", occurredAt: "2025-12-20T00:00:00Z", taskId: "t-101", branch: "fm/next", note: null },
      });

      // An explicit null in the source is kept as null.
      const withNull = mod.rewriteTaskDispatched({ ...raw, note: null }, {});
      expect(withNull.ok).toBe(true);
      expect(withNull.value.note).toBeNull();

      // An `undefined` change is no change.
      expect(mod.rewriteTaskDispatched(raw, { occurredAt: undefined, note: undefined }).value).toEqual(raw);
      assertTypeScriptCompiles(emitted.dir, readTree(emitted.dir), { ...STRICT_TSC_INIT, exactOptionalPropertyTypes: false });

      // An invalid source fails with the decoder's issues.
      const badSource = mod.rewriteTaskDispatched({ ...raw, ts: "not-a-number" });
      expect(badSource.ok).toBe(false);
    } finally {
      emitted.cleanup();
    }
  });

  test("rewrite does not materialize @default fields the source omits, and encodes changes on the wire", async () => {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, "idle-exit/meta.json"), "utf8"));
    const emitted = await emitCodecs(root, { keys: "snake_case" });
    try {
      const mod = await import(pathToFileURL(join(emitted.dir, "IdleExitConfig.codec.ts")).href);

      const raw = { grace_seconds: 60, unknown_key: "kept_quietly" };
      const rewritten = mod.rewriteIdleExitConfig(raw);
      expect(rewritten.ok).toBe(true);
      // `workers` carries @default true but is absent from the source: it stays out.
      expect("workers" in rewritten.value).toBe(false);
      expect(rewritten.value).toEqual({ unknown_key: "kept_quietly", grace_seconds: 60 });

      // A change is applied under the logical name and emitted under the wire key, in wire format.
      const withChange = mod.rewriteIdleExitConfig(raw, { workers: false });
      expect(withChange.ok).toBe(true);
      expect(withChange.value.workers).toBe("off");
    } finally {
      emitted.cleanup();
    }
  });
});

describe("@fileFormat, @fileListFormat, and keys matrix", () => {
  test("all @fileFormat values decode and encode accurately in JSON and key=value", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::formats",
          children: [
            {
              "object.value": {
                name: "AllFormats",
                children: [
                  { "field.timestamp": { name: "tsIso", "@required": true, "@fileFormat": "iso8601" } },
                  { "field.timestamp": { name: "tsSec", "@required": true, "@fileFormat": "unixSeconds" } },
                  { "field.timestamp": { name: "tsMs", "@required": true, "@fileFormat": "unixMillis" } },
                  { "field.date": { name: "dIso", "@required": true, "@fileFormat": "isoDate" } },
                  { "field.date": { name: "dBasic", "@required": true, "@fileFormat": "basicDate" } },
                  { "field.boolean": { name: "bTf", "@required": true, "@fileFormat": "trueFalse" } },
                  { "field.boolean": { name: "bOnOff", "@required": true, "@fileFormat": "onOff" } },
                  { "field.boolean": { name: "bYesNo", "@required": true, "@fileFormat": "yesNo" } },
                  { "field.boolean": { name: "bOneZero", "@required": true, "@fileFormat": "oneZero" } },
                  { "field.string": { name: "sAuto", "@required": true, "@fileFormat": "auto" } },
                  { "field.string": { name: "sQuoted", "@required": true, "@fileFormat": "quoted" } },
                  { "field.string": { name: "sSingle", "@required": true, "@fileFormat": "singleQuoted" } },
                  { "field.string": { name: "sRaw", "@required": true, "@fileFormat": "raw" } },
                ],
              },
            },
          ],
        },
      }),
    );

    const emitted = await emitCodecs(root);
    try {
      assertZeroExternalImports(emitted.files);
      assertTypeScriptCompiles(emitted.dir, emitted.files, STRICT_TSC_INIT);

      const mod = await import(pathToFileURL(join(emitted.dir, "AllFormats.codec.ts")).href);

      const wireJson = {
        tsIso: "2026-12-20T12:34:56.000Z",
        tsSec: 1797770096,
        tsMs: 1797770096123,
        dIso: "2026-12-20",
        dBasic: "20261220",
        bTf: true,
        bOnOff: "on",
        bYesNo: "no",
        bOneZero: 1,
        sAuto: "hello world",
        sQuoted: "plain",
        sSingle: "keep $var",
        sRaw: '"verbatim"',
      };

      const decoded = mod.decodeAllFormats(wireJson);
      expect(decoded.ok).toBe(true);
      expect(decoded.value).toEqual({
        tsIso: "2026-12-20T12:34:56.000Z",
        tsSec: "2026-12-20T12:34:56Z",
        tsMs: "2026-12-20T12:34:56.123Z",
        dIso: "2026-12-20",
        dBasic: "2026-12-20",
        bTf: true,
        bOnOff: true,
        bYesNo: false,
        bOneZero: true,
        sAuto: "hello world",
        sQuoted: "plain",
        sSingle: "keep $var",
        sRaw: '"verbatim"',
      });

      expect(mod.encodeAllFormats(decoded.value)).toEqual(wireJson);

      // Verify key=value formatting and parsing for every format.
      const kv = mod.formatAllFormatsKeyValue(decoded.value);
      expect(kv).toContain("tsSec=1797770096\n");
      expect(kv).toContain("tsMs=1797770096123\n");
      expect(kv).toContain("dBasic=20261220\n");
      expect(kv).toContain("bTf=true\n");
      expect(kv).toContain("bOnOff=on\n");
      expect(kv).toContain("bYesNo=no\n");
      expect(kv).toContain("bOneZero=1\n");
      expect(kv).toContain("sAuto=hello world\n");
      expect(kv).toContain('sQuoted="plain"\n');
      expect(kv).toContain("sSingle='keep $var'\n");
      expect(kv).toContain('sRaw="verbatim"\n');

      // auto quoting adds double quotes when a value has leading/trailing whitespace or '#'.
      const kvWithHash = mod.formatAllFormatsKeyValue({ ...decoded.value, sAuto: "a # b" });
      expect(kvWithHash).toContain('sAuto="a # b"\n');
      expect(mod.parseAllFormatsKeyValue(kvWithHash).value.sAuto).toBe("a # b");

      const parsedKv = mod.parseAllFormatsKeyValue(kv);
      expect(parsedKv.issues).toEqual([]);
      expect(parsedKv.value).toEqual(decoded.value);

      // Invalid basicDate rejected (month 13 / day 32).
      const badDate = mod.decodeAllFormats({ ...wireJson, dBasic: "20260230" });
      expect(badDate.ok).toBe(false);
      expect(badDate.issues[0].path).toBe("dBasic");
    } finally {
      emitted.cleanup();
    }
  });

  test("all @fileListFormat values (comma, space, colon, json) compose with @fileFormat", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::lists",
          children: [
            {
              "object.value": {
                name: "ListRecord",
                children: [
                  { "field.string": { name: "tags", isArray: true, "@required": true, "@fileListFormat": "comma" } },
                  { "field.string": { name: "args", isArray: true, "@required": true, "@fileListFormat": "space" } },
                  { "field.string": { name: "paths", isArray: true, "@required": true, "@fileListFormat": "colon" } },
                  { "field.int": { name: "ports", isArray: true, "@required": true, "@fileListFormat": "json" } },
                  {
                    "field.timestamp": {
                      name: "checkpoints",
                      isArray: true,
                      "@required": true,
                      "@fileFormat": "unixSeconds",
                      "@fileListFormat": "comma",
                    },
                  },
                ],
              },
            },
          ],
        },
      }),
    );

    const emitted = await emitCodecs(root);
    try {
      assertTypeScriptCompiles(emitted.dir, emitted.files, STRICT_TSC_INIT);
      const mod = await import(pathToFileURL(join(emitted.dir, "ListRecord.codec.ts")).href);

      // JSON decode + encode: comma/space/colon become delimited strings; json stays a native JSON array.
      const wireJson = {
        tags: "a,b,c",
        args: "--fast --quiet",
        paths: "/usr/bin:/usr/local/bin",
        ports: [80, 443],
        checkpoints: "1766188800,1766188860",
      };
      const decoded = mod.decodeListRecord(wireJson);
      expect(decoded.ok).toBe(true);
      expect(decoded.value).toEqual({
        tags: ["a", "b", "c"],
        args: ["--fast", "--quiet"],
        paths: ["/usr/bin", "/usr/local/bin"],
        ports: [80, 443],
        checkpoints: ["2025-12-20T00:00:00Z", "2025-12-20T00:01:00Z"],
      });
      expect(mod.encodeListRecord(decoded.value)).toEqual(wireJson);

      // key=value round-trip including @fileListFormat: "json".
      const kv = mod.formatListRecordKeyValue(decoded.value);
      expect(kv).toContain("tags=a,b,c\n");
      expect(kv).toContain("args=--fast --quiet\n");
      expect(kv).toContain("paths=/usr/bin:/usr/local/bin\n");
      expect(kv).toContain("ports=[80,443]\n");
      expect(kv).toContain("checkpoints=1766188800,1766188860\n");

      const parsedKv = mod.parseListRecordKeyValue(kv);
      expect(parsedKv.issues).toEqual([]);
      expect(parsedKv.value).toEqual(decoded.value);
    } finally {
      emitted.cleanup();
    }
  });

  test("keys option supports literal, snake_case, kebab-case, upper_snake, pascal, and custom fn with @fileKey override", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::keys",
          children: [
            {
              "object.value": {
                name: "Item",
                children: [
                  { "field.string": { name: "taskId", "@required": true } },
                  { "field.int": { name: "retryCount", "@required": true, "@fileKey": "r" } },
                ],
              },
            },
          ],
        },
      }),
    );

    const cases: Array<[NonNullable<RecordCodecFileOptions["keys"]>, string]> = [
      ["literal", "taskId"],
      ["snake_case", "task_id"],
      ["kebab-case", "task-id"],
      ["upper_snake", "TASK_ID"],
      ["pascal", "TaskId"],
      [(field) => `x_${field.name}`, "x_taskId"],
    ];

    for (const [keysOpt, expectedKey] of cases) {
      const emitted = await emitCodecs(root, { keys: keysOpt });
      try {
        const mod = await import(pathToFileURL(join(emitted.dir, "Item.codec.ts")).href);
        const wire: Record<string, unknown> = { [expectedKey]: "t-1", r: 3 };
        const dec = mod.decodeItem(wire);
        expect(dec).toEqual({ ok: true, value: { taskId: "t-1", retryCount: 3 } });
        expect(mod.encodeItem(dec.value)).toEqual(wire);
      } finally {
        emitted.cleanup();
      }
    }
  });

  test("key=value round-trips strings holding quotes, backslashes, and newlines; array-of-map encodes as an array", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::escapes",
          children: [
            {
              "object.value": {
                name: "Escapes",
                children: [
                  { "field.string": { name: "sAuto", "@required": true } },
                  { "field.string": { name: "sQuoted", "@required": true, "@fileFormat": "quoted" } },
                  { "field.string": { name: "sSingle", "@required": true, "@fileFormat": "singleQuoted" } },
                  { "field.string": { name: "sJson", isArray: true, "@required": true, "@fileListFormat": "json" } },
                ],
              },
            },
            {
              "object.value": {
                name: "MapArray",
                children: [{ "field.map": { name: "rows", isArray: true, "@required": true, "@valueType": "int" } }],
              },
            },
          ],
        },
      }),
    );

    const emitted = await emitCodecs(root);
    try {
      assertTypeScriptCompiles(emitted.dir, emitted.files, STRICT_TSC_INIT);
      const mod = await import(pathToFileURL(join(emitted.dir, "Escapes.codec.ts")).href);
      const nasty = [
        'say "hi"',
        "a\nb",
        "C:\\path\\n",
        "it's \"both\"",
        "tab\there \\ end",
        "a='b'",
      ];
      for (const v of nasty) {
        const value = { sAuto: v, sQuoted: v, sSingle: v, sJson: [v, "x"] };
        const parsed = mod.parseEscapesKeyValue(mod.formatEscapesKeyValue(value));
        expect(parsed.issues).toEqual([]);
        expect(parsed.value).toEqual(value);
      }

      const arr = await import(pathToFileURL(join(emitted.dir, "MapArray.codec.ts")).href);
      const wire = { rows: [{ a: 1 }, { b: 2 }] };
      const dec = arr.decodeMapArray(wire);
      expect(dec).toEqual({ ok: true, value: wire });
      expect(arr.encodeMapArray(dec.value)).toEqual(wire);
    } finally {
      emitted.cleanup();
    }
  });
});

describe("decodeLines duplicate-key policy", () => {
  const DUP_LINE = '{"v":1,"type":"task.dispatched","ts":1766188800,"task":"t-1","branch":"first","branch":"second"}';

  async function fleetModule() {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, "fleet-ledger/meta.json"), "utf8"));
    const emitted = await emitCodecs(root);
    const mod = await import(pathToFileURL(join(emitted.dir, "TaskDispatched.codec.ts")).href);
    const base = await import(pathToFileURL(join(emitted.dir, "FleetEvent.codec.ts")).href);
    const rt = await import(pathToFileURL(join(emitted.dir, "_codec.ts")).href);
    return { mod, base, rt, cleanup: emitted.cleanup };
  }

  test("default keeps the last occurrence (the documented JSON.parse behavior)", async () => {
    const { mod, rt, cleanup } = await fleetModule();
    try {
      const res = rt.decodeLines(DUP_LINE + "\n", mod.decodeTaskDispatched) as {
        records: Array<Record<string, unknown>>;
        issues: unknown[];
      };
      expect(res.issues).toEqual([]);
      expect(res.records).toHaveLength(1);
      expect(res.records[0]!.branch).toBe("second");
    } finally {
      cleanup();
    }
  });

  test("duplicateKeys: first keeps the first occurrence", async () => {
    const { mod, rt, cleanup } = await fleetModule();
    try {
      const res = rt.decodeLines(DUP_LINE + "\n", mod.decodeTaskDispatched, { duplicateKeys: "first" }) as {
        records: Array<Record<string, unknown>>;
        issues: unknown[];
      };
      expect(res.issues).toEqual([]);
      expect(res.records).toHaveLength(1);
      expect(res.records[0]!.branch).toBe("first");
    } finally {
      cleanup();
    }
  });

  test("duplicateKeys: refuse rejects the line with an issue naming the line and the key", async () => {
    const { mod, rt, cleanup } = await fleetModule();
    try {
      const cleanLine = '{"v":1,"type":"task.dispatched","ts":1766188800,"task":"t-1","branch":"good"}';
      const text = `${cleanLine}\n${DUP_LINE}\n`;
      const res = rt.decodeLines(text, mod.decodeTaskDispatched, { duplicateKeys: "refuse" }) as {
        records: Array<Record<string, unknown>>;
        issues: Array<{ line: number; path: string; code: string; message: string }>;
      };
      // Line 1 (no duplicate) still decodes; line 2 is refused and names line + key.
      expect(res.records).toHaveLength(1);
      expect(res.records[0]!.branch).toBe("good");
      expect(res.issues).toEqual([
        { line: 2, path: "branch", code: "duplicate_key", message: 'duplicate key "branch"' },
      ]);
    } finally {
      cleanup();
    }
  });

  test("escaped spellings of one key count as the same key, for first and refuse", async () => {
    const { mod, rt, cleanup } = await fleetModule();
    try {
      // \u0062ranch decodes to "branch": the same key as the plain spelling.
      const escaped = '{"v":1,"type":"task.dispatched","ts":1766188800,"task":"t-1","branch":"first","\\u0062ranch":"second"}';
      const first = rt.decodeLines(escaped + "\n", mod.decodeTaskDispatched, { duplicateKeys: "first" }) as {
        records: Array<Record<string, unknown>>;
      };
      expect(first.records).toHaveLength(1);
      expect(first.records[0]!.branch).toBe("first");
      const refused = rt.decodeLines(escaped + "\n", mod.decodeTaskDispatched, { duplicateKeys: "refuse" }) as {
        records: unknown[];
        issues: Array<{ line: number; path: string; code: string; message: string }>;
      };
      expect(refused.records).toHaveLength(0);
      expect(refused.issues).toEqual([{ line: 1, path: "branch", code: "duplicate_key", message: 'duplicate key "branch"' }]);
    } finally {
      cleanup();
    }
  });

  test("a repeated key inside a nested object is found, and its path names the location", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::nested",
          children: [
            {
              "object.value": {
                name: "Child",
                children: [
                  { "field.int": { name: "x", "@required": true } },
                  { "field.string": { name: "y" } },
                ],
              },
            },
            {
              "object.value": {
                name: "Parent",
                children: [{ "field.object": { name: "child", "@objectRef": "acme::nested::Child", "@required": true } }],
              },
            },
          ],
        },
      }),
    );
    const emitted = await emitCodecs(root);
    try {
      const mod = await import(pathToFileURL(join(emitted.dir, "Parent.codec.ts")).href);
      const rt = await import(pathToFileURL(join(emitted.dir, "_codec.ts")).href);
      const line = '{"child":{"x":1,"x":2,"y":"s"}}';

      const last = rt.decodeLines(line + "\n", mod.decodeParent);
      expect(last.records[0].child.x).toBe(2);

      const first = rt.decodeLines(line + "\n", mod.decodeParent, { duplicateKeys: "first" });
      expect(first.issues).toEqual([]);
      expect(first.records[0].child.x).toBe(1);

      const refused = rt.decodeLines(line + "\n", mod.decodeParent, { duplicateKeys: "refuse" });
      expect(refused.records).toHaveLength(0);
      expect(refused.issues).toEqual([{ line: 1, path: "child.x", code: "duplicate_key", message: 'duplicate key "x"' }]);

      // An untouched nested object keeps its unknown keys and gains no absent optional field.
      const nested = { child: { x: 1, extra: "kept" } };
      expect(mod.rewriteParent(nested, {})).toEqual({ ok: true, value: nested });
    } finally {
      emitted.cleanup();
    }
  });

  test("repeats after and inside nested values, and third occurrences, are all handled", async () => {
    const { rt, cleanup } = await fleetModule();
    try {
      const identity = (raw: unknown) => ({ ok: true, value: raw });
      const cases: Array<[string, unknown, string]> = [
        ['{"a":{"x":1},"b":2,"b":3}', { a: { x: 1 }, b: 2 }, "b"],
        ['{"a":[1],"b":2,"b":3}', { a: [1], b: 2 }, "b"],
        ['{"a":{"x":1},"a":{"x":2}}', { a: { x: 1 } }, "a"],
        ['{"a":1,"a":2,"a":3}', { a: 1 }, "a"],
      ];
      for (const [text, expected, path] of cases) {
        const first = rt.decodeLines(text + "\n", identity, { duplicateKeys: "first" });
        expect(first.issues).toEqual([]);
        expect(first.records).toEqual([expected]);
        const refused = rt.decodeLines(text + "\n", identity, { duplicateKeys: "refuse" });
        expect(refused.records).toEqual([]);
        expect(refused.issues.map((i: { path: string }) => i.path)).toEqual([path]);
      }
      // Invalid JSON stays invalid under every policy.
      const bad = rt.decodeLines('{"a":1,"a":}\n', identity, { duplicateKeys: "first" });
      expect(bad.records).toEqual([]);
      expect(bad.issues.map((i: { code: string }) => i.code)).toEqual(["bad_json"]);
      // An issue names the place and never quotes the file: the text may hold a secret.
      const torn = rt.decodeLines("s3cret-token\n", identity, {});
      expect(torn.issues.map((i: { message: string }) => i.message)).toEqual(["invalid JSON"]);
      const issues: { message: string }[] = [];
      rt.parseKvList("s3cret-token", "keys", "json", issues, (item: string) => item);
      expect(issues.map((i) => i.message)).toEqual(["keys must be a JSON array"]);
    } finally {
      cleanup();
    }
  });

  test("a line without duplicates is untouched by first and refuse", async () => {
    const { base, rt, cleanup } = await fleetModule();
    try {
      const sample = readFileSync(join(FIXTURES, "fleet-ledger/sample.jsonl"), "utf8");
      const plain = rt.decodeLines(sample, base.decodeFleetEvent);
      const first = rt.decodeLines(sample, base.decodeFleetEvent, { duplicateKeys: "first" });
      const refuse = rt.decodeLines(sample, base.decodeFleetEvent, { duplicateKeys: "refuse" });
      expect(first.records).toEqual(plain.records);
      expect(first.issues).toEqual(plain.issues);
      expect(refuse.records).toEqual(plain.records);
      expect(refuse.issues).toEqual(plain.issues);
    } finally {
      cleanup();
    }
  });
});

describe("readAppendOnly (append-only log reader)", () => {
  async function ledger() {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, "fleet-ledger/meta.json"), "utf8"));
    const emitted = await emitCodecs(root);
    const mod = await import(pathToFileURL(join(emitted.dir, "TaskDispatched.codec.ts")).href);
    const rt = await import(pathToFileURL(join(emitted.dir, "_codec.ts")).href);
    return { mod, rt, cleanup: emitted.cleanup };
  }

  const line = (branch: string, ts = 1766188800): string =>
    JSON.stringify({ v: 1, type: "task.dispatched", ts, task: "t-1", branch }) + "\n";

  test("reads from a byte position, returns records and the next position, and continues after an append", async () => {
    const { mod, rt, cleanup } = await ledger();
    const dir = mkdtempSync(join(tmpdir(), "mo-append-"));
    try {
      const path = join(dir, "ledger.jsonl");
      writeFileSync(path, line("first") + line("second"));
      const bytes = readFileSync(path);
      const r1 = rt.readAppendOnly(bytes, 0, mod.decodeTaskDispatched);
      expect(r1.records).toHaveLength(2);
      expect(r1.issues).toEqual([]);
      expect(r1.nextByte).toBe(bytes.length);
      expect(r1.nextLine).toBe(3);

      appendFileSync(path, line("third"));
      const grown = readFileSync(path);
      const r2 = rt.readAppendOnly(grown, r1.nextByte, mod.decodeTaskDispatched, { startLine: r1.nextLine });
      expect(r2.records).toHaveLength(1);
      expect(r2.records[0].branch).toBe("third");
      expect(r2.nextByte).toBe(grown.length);
      expect(r2.nextLine).toBe(4);

      // Nothing new since the last read: empty result, position unchanged.
      const r3 = rt.readAppendOnly(grown, r2.nextByte, mod.decodeTaskDispatched);
      expect(r3.records).toHaveLength(0);
      expect(r3.issues).toEqual([]);
      expect(r3.nextByte).toBe(r2.nextByte);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });

  test("a last line without a newline is left for the next read", async () => {
    const { mod, rt, cleanup } = await ledger();
    const dir = mkdtempSync(join(tmpdir(), "mo-append-"));
    try {
      const path = join(dir, "ledger.jsonl");
      const torn = '{"v":1,"type":"task.dispatched","ts":1766188800,"task":"t-1","br';
      writeFileSync(path, line("whole") + torn);
      const bytes = readFileSync(path);
      const r1 = rt.readAppendOnly(bytes, 0, mod.decodeTaskDispatched);
      expect(r1.records).toHaveLength(1);
      expect(r1.records[0].branch).toBe("whole");
      expect(r1.issues).toEqual([]);
      // The torn line is not consumed: the position stops after the whole line's newline.
      expect(r1.nextByte).toBe(Buffer.byteLength(line("whole")));

      appendFileSync(path, 'anch":"torn"}\n');
      const grown = readFileSync(path);
      const r2 = rt.readAppendOnly(grown, r1.nextByte, mod.decodeTaskDispatched);
      expect(r2.records).toHaveLength(1);
      expect(r2.records[0].branch).toBe("torn");
      expect(r2.issues).toEqual([]);
      expect(r2.nextByte).toBe(grown.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });

  test("positions count UTF-8 bytes, not characters, across multi-byte content", async () => {
    const { mod, rt, cleanup } = await ledger();
    const dir = mkdtempSync(join(tmpdir(), "mo-append-"));
    try {
      const path = join(dir, "ledger.jsonl");
      const emoji =
        JSON.stringify({ v: 1, type: "task.dispatched", ts: 1766188800, task: "t-1", branch: "fm/codec 🚀 日本語" }) + "\n";
      // The fixture proves the distinction: the line is longer in bytes than in characters.
      expect(Buffer.byteLength(emoji)).toBeGreaterThan(emoji.length);
      writeFileSync(path, emoji);
      const r1 = rt.readAppendOnly(readFileSync(path), 0, mod.decodeTaskDispatched);
      expect(r1.records).toHaveLength(1);
      expect(r1.records[0].branch).toBe("fm/codec 🚀 日本語");
      expect(r1.nextByte).toBe(Buffer.byteLength(emoji));

      appendFileSync(path, line("after"));
      const grown = readFileSync(path);
      const r2 = rt.readAppendOnly(grown, r1.nextByte, mod.decodeTaskDispatched);
      expect(r2.records).toHaveLength(1);
      expect(r2.records[0].branch).toBe("after");
      expect(r2.nextByte).toBe(grown.length);

      // Re-reading the whole file from 0 still decodes the multi-byte record intact.
      const whole = rt.readAppendOnly(grown, 0, mod.decodeTaskDispatched);
      expect(whole.records).toHaveLength(2);
      expect(whole.records[0].branch).toBe("fm/codec 🚀 日本語");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });

  test("a file shorter than the position restarts from the beginning (truncation or rotation)", async () => {
    const { mod, rt, cleanup } = await ledger();
    const dir = mkdtempSync(join(tmpdir(), "mo-append-"));
    try {
      const path = join(dir, "ledger.jsonl");
      writeFileSync(path, line("one") + line("two"));
      const full = readFileSync(path);
      const rFull = rt.readAppendOnly(full, 0, mod.decodeTaskDispatched);
      expect(rFull.records).toHaveLength(2);

      // The file is replaced by a shorter one: the old position is past its end.
      writeFileSync(path, line("rotated"));
      const rotated = readFileSync(path);
      expect(rotated.length).toBeLessThan(rFull.nextByte);
      const r = rt.readAppendOnly(rotated, rFull.nextByte, mod.decodeTaskDispatched);
      expect(r.records).toHaveLength(1);
      expect(r.records[0].branch).toBe("rotated");
      expect(r.nextByte).toBe(rotated.length);
      expect(r.nextLine).toBe(2);
      // A carried line number restarts with the file.
      expect(rt.readAppendOnly(rotated, rFull.nextByte, mod.decodeTaskDispatched, { startLine: rFull.nextLine }).nextLine).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });

  test("nextByte counts file bytes when the content has a BOM or invalid UTF-8", async () => {
    const { mod, rt, cleanup } = await ledger();
    try {
      for (const prefix of [[0xef, 0xbb, 0xbf], [0xff, 0x0a]]) {
        const bytes = Buffer.concat([Buffer.from(prefix), Buffer.from(line("one") + '{"torn')]);
        const res = rt.readAppendOnly(bytes, 0, mod.decodeTaskDispatched);
        expect(res.records).toHaveLength(1);
        expect(res.nextByte).toBe(bytes.lastIndexOf(0x0a) + 1);
      }
    } finally {
      cleanup();
    }
  });

  test("startLine numbers issues and nextLine continues them across reads", async () => {
    const { mod, rt, cleanup } = await ledger();
    const dir = mkdtempSync(join(tmpdir(), "mo-append-"));
    try {
      const path = join(dir, "ledger.jsonl");
      writeFileSync(path, line("ok") + "{not-json\n" + line("later"));
      const bytes = readFileSync(path);
      const r1 = rt.readAppendOnly(bytes, 0, mod.decodeTaskDispatched, { startLine: 10 });
      expect(r1.records).toHaveLength(2);
      expect(r1.issues.map((i: { line: number; code: string }) => [i.line, i.code])).toEqual([[11, "bad_json"]]);
      expect(r1.nextLine).toBe(13);

      appendFileSync(path, line("more"));
      const grown = readFileSync(path);
      const r2 = rt.readAppendOnly(grown, r1.nextByte, mod.decodeTaskDispatched, { startLine: r1.nextLine });
      expect(r2.records).toHaveLength(1);
      expect(r2.issues).toEqual([]);
      expect(r2.nextLine).toBe(14);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });

  test("the duplicateKeys policy passes through to each line", async () => {
    const { mod, rt, cleanup } = await ledger();
    const dir = mkdtempSync(join(tmpdir(), "mo-append-"));
    try {
      const path = join(dir, "ledger.jsonl");
      writeFileSync(path, line("clean") + '{"v":1,"type":"task.dispatched","ts":1766188800,"task":"t-1","branch":"a","branch":"b"}\n');
      const bytes = readFileSync(path);
      const res = rt.readAppendOnly(bytes, 0, mod.decodeTaskDispatched, { duplicateKeys: "refuse" });
      expect(res.records).toHaveLength(1);
      expect(res.records[0].branch).toBe("clean");
      expect(res.issues).toEqual([{ line: 2, path: "branch", code: "duplicate_key", message: 'duplicate key "branch"' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });
});

describe("Markdown list format", () => {
  async function markdownRuntime() {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, "idle-exit/meta.json"), "utf8"));
    const emitted = await emitCodecs(root);
    const rt = await import(pathToFileURL(join(emitted.dir, "_codec.ts")).href);
    return { rt, cleanup: emitted.cleanup };
  }

  test("a flat list of - items parses; blank lines are skipped; item content is trimmed", async () => {
    const { rt, cleanup } = await markdownRuntime();
    try {
      const res = rt.parseMarkdownList("- alpha\n- beta  \n\n- gamma\n- delta\t\n");
      expect(res.items).toEqual(["alpha", "beta", "gamma", "delta"]);
      expect(res.issues).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test("non-list lines are bad_line issues naming the line; the items still collect", async () => {
    const { rt, cleanup } = await markdownRuntime();
    try {
      const res = rt.parseMarkdownList("# Tasks\n- alpha\n* beta\n  - nested\n1. numbered\n- gamma\n");
      expect(res.items).toEqual(["alpha", "gamma"]);
      expect(res.issues).toEqual([
        { path: "", code: "bad_line", message: 'line 1: expected a "- " list item' },
        { path: "", code: "bad_line", message: 'line 3: expected a "- " list item' },
        { path: "", code: "bad_line", message: 'line 4: expected a "- " list item' },
        { path: "", code: "bad_line", message: 'line 5: expected a "- " list item' },
      ]);
    } finally {
      cleanup();
    }
  });

  test("a dash without a space is not an item; an empty item is kept", async () => {
    const { rt, cleanup } = await markdownRuntime();
    try {
      const res = rt.parseMarkdownList("-nospace\n- \n");
      expect(res.items).toEqual([""]);
      expect(res.issues).toEqual([{ path: "", code: "bad_line", message: 'line 1: expected a "- " list item' }]);
    } finally {
      cleanup();
    }
  });

  test("format writes one - line per item with a trailing newline, and round-trips", async () => {
    const { rt, cleanup } = await markdownRuntime();
    try {
      expect(rt.formatMarkdownList(["alpha", "beta"])).toBe("- alpha\n- beta\n");
      expect(rt.formatMarkdownList([])).toBe("");
      const res = rt.parseMarkdownList(rt.formatMarkdownList(["alpha", "beta", "gamma"]));
      expect(res.items).toEqual(["alpha", "beta", "gamma"]);
      expect(res.issues).toEqual([]);
    } finally {
      cleanup();
    }
  });
});

describe("shipped samples", () => {
  const SAMPLES = join(import.meta.dir, "..", "samples");

  test("the sample model's codecs accept the valid samples and refuse the invalid ones", async () => {
    const root = await loadMetaJson(readFileSync(join(SAMPLES, "meta.sample.json"), "utf8"));
    const emitted = await emitCodecs(root);
    try {
      const mod = await import(pathToFileURL(join(emitted.dir, "SampleEntry.codec.ts")).href);
      const rt = await import(pathToFileURL(join(emitted.dir, "_codec.ts")).href);

      // JSON record.
      const validRec = mod.decodeSampleEntry(JSON.parse(readFileSync(join(SAMPLES, "record-valid.json"), "utf8")));
      expect(validRec.ok).toBe(true);
      const invalidRec = mod.decodeSampleEntry(JSON.parse(readFileSync(join(SAMPLES, "record-invalid.json"), "utf8")));
      expect(invalidRec.ok).toBe(false);
      expect(invalidRec.issues.map((i: { path: string; code: string }) => [i.path, i.code])).toEqual([["count", "bad_type"]]);

      // JSON Lines.
      const validLed = rt.decodeLines(readFileSync(join(SAMPLES, "ledger-valid.jsonl"), "utf8"), mod.decodeSampleEntry, { eof: true });
      expect(validLed.records).toHaveLength(2);
      expect(validLed.issues).toEqual([]);
      const invalidLed = rt.decodeLines(readFileSync(join(SAMPLES, "ledger-invalid.jsonl"), "utf8"), mod.decodeSampleEntry, { eof: true });
      expect(invalidLed.records).toHaveLength(1);
      expect(invalidLed.issues.map((i: { line: number; code: string }) => [i.line, i.code])).toEqual([[2, "bad_json"], [3, "bad_type"]]);

      // key=value.
      const validKv = mod.parseSampleEntryKeyValue(readFileSync(join(SAMPLES, "settings-valid.conf"), "utf8"));
      expect(validKv.ok).toBe(true);
      expect(validKv.issues).toEqual([]);
      const invalidKv = mod.parseSampleEntryKeyValue(readFileSync(join(SAMPLES, "settings-invalid.conf"), "utf8"));
      expect(invalidKv.ok).toBe(false);
      expect(invalidKv.issues.map((i: { code: string }) => i.code)).toEqual(["bad_line", "bad_type"]);

      // Markdown list.
      const validList = rt.parseMarkdownList(readFileSync(join(SAMPLES, "list-valid.md"), "utf8"));
      expect(validList.items).toEqual(["alpha", "beta", "gamma"]);
      expect(validList.issues).toEqual([]);
      const invalidList = rt.parseMarkdownList(readFileSync(join(SAMPLES, "list-invalid.md"), "utf8"));
      expect(invalidList.items).toEqual(["gamma"]);
      expect(invalidList.issues.map((i: { code: string }) => i.code)).toEqual(["bad_line", "bad_line"]);
    } finally {
      emitted.cleanup();
    }
  });
});

describe("recordCodecFile guard errors", () => {
  test("refuses @fileListFormat on a non-array field", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::err",
          children: [
            {
              "object.value": {
                name: "Bad",
                children: [{ "field.string": { name: "name", "@fileListFormat": "comma" } }],
              },
            },
          ],
        },
      }),
    );
    await expect(emitCodecs(root)).rejects.toThrow(/@fileListFormat is only allowed on isArray: true fields/);
    expect(new FilesCodecError("x")).toBeInstanceOf(FilesCodecError);
  });

  test("refuses delimited @fileListFormat on an array of objects", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::err",
          children: [
            {
              "object.value": {
                name: "Item",
                children: [{ "field.string": { name: "k", "@required": true } }],
              },
            },
            {
              "object.value": {
                name: "Holder",
                children: [
                  {
                    "field.object": {
                      name: "items",
                      "@objectRef": "acme::err::Item",
                      isArray: true,
                      "@fileListFormat": "comma",
                    },
                  },
                ],
              },
            },
          ],
        },
      }),
    );
    await expect(emitCodecs(root)).rejects.toThrow(/requires a scalar array field/);
  });

  test("refuses duplicate resolved wire keys on the same object", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::err",
          children: [
            {
              "object.value": {
                name: "Dup",
                children: [
                  { "field.string": { name: "first", "@fileKey": "k" } },
                  { "field.string": { name: "second", "@fileKey": "k" } },
                ],
              },
            },
          ],
        },
      }),
    );
    await expect(emitCodecs(root)).rejects.toThrow(/both map to file key "k"/);
  });
});

describe("package layout and jsonSchemaFile() Ajv agreement", () => {
  test("emitted code compiles under strict tsc in package layout and agrees with jsonSchemaFile() via Ajv", async () => {
    const root = await loadMetaJson(
      JSON.stringify({
        "metadata.root": {
          package: "acme::records",
          children: [
            {
              "object.value": {
                name: "AuditEntry",
                children: [
                  { "field.string": { name: "actor", "@required": true } },
                  { "field.int": { name: "code", "@required": true } },
                  { "field.timestamp": { name: "occurredAt", "@required": true } },
                  { "field.string": { name: "reason" } },
                ],
              },
            },
          ],
        },
      }),
    );

    const dir = mkdtempSync(join(tmpdir(), "mo-pack-files-pkg-"));
    try {
      await runGen({
        metadata: root,
        config: {
          outDir: dir,
          outputLayout: "package",
          generators: [recordCodecFile(), jsonSchemaFile()],
        },
      });
      const files = readTree(dir);
      const tsFiles = Object.fromEntries(Object.entries(files).filter(([k]) => k.endsWith(".ts")));
      assertZeroExternalImports(tsFiles);
      assertTypeScriptCompiles(dir, tsFiles, STRICT_TSC_INIT);

      const codecRel = Object.keys(files).find((k) => k.endsWith("AuditEntry.codec.ts"));
      const schemaRel = Object.keys(files).find((k) => k.endsWith("AuditEntry.schema.json"));
      expect(codecRel).toBeDefined();
      expect(schemaRel).toBeDefined();

      const mod = await import(pathToFileURL(join(dir, codecRel!)).href);
      const schema = JSON.parse(files[schemaRel!]!);
      const ajv = new Ajv2020({ strict: false });
      addFormats(ajv);
      const validate = ajv.compile(schema);

      const validRecord = {
        actor: "alice",
        code: 200,
        occurredAt: "2026-12-20T12:00:00.000Z",
        reason: null,
      };
      const dec = mod.decodeAuditEntry(validRecord);
      expect(dec.ok).toBe(true);
      const encoded = mod.encodeAuditEntry(dec.value);
      expect(validate(encoded)).toBe(true);

      const invalidRecord = {
        actor: "alice",
        code: "not-an-int",
        occurredAt: "2026-12-20T12:00:00.000Z",
      };
      expect(mod.decodeAuditEntry(invalidRecord).ok).toBe(false);
      expect(validate(invalidRecord)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("the database-expression spellings are the ones every port reads", () => {
  const corpus = join(import.meta.dir, "../../../../fixtures/default-expression-conformance/expected.json");
  const { spellings } = JSON.parse(readFileSync(corpus, "utf8")) as { spellings: string[] };
  expect([...SQL_EXPR_DEFAULTS]).toEqual(spellings);
});

async function emitModules(
  children: unknown[],
  opts: RecordCodecFileOptions,
  consumer: string,
): Promise<{ dir: string; load: (name: string) => Promise<any>; cleanup: () => void }> {
  const root = await loadMetaJson(JSON.stringify({ "metadata.root": { package: "acme::opts", children } }));
  const emitted = await emitCodecs(root, opts);
  writeFileSync(join(emitted.dir, "consumer.ts"), consumer, "utf8");
  assertTypeScriptCompiles(emitted.dir, { ...emitted.files, "consumer.ts": consumer }, STRICT_TSC_INIT);
  return {
    dir: emitted.dir,
    load: (name) => import(pathToFileURL(join(emitted.dir, `${name}.codec.ts`)).href),
    cleanup: emitted.cleanup,
  };
}

describe("databaseKeys: omit", () => {
  test("leaves a uuid-generated key out, and keeps a key without a generation", async () => {
    const entity = (name: string, identity: Record<string, unknown>) => ({
      "object.entity": {
        name,
        children: [
          { "field.uuid": { name: "id", "@required": true } },
          { "field.string": { name: "title", "@required": true } },
          { "identity.primary": { name: "pk", "@fields": ["id"], ...identity } },
        ],
      },
    });
    const emitted = await emitModules(
      [entity("Made", { "@generation": "uuid" }), entity("Given", {})],
      { databaseKeys: "omit" },
      `import type { Made } from "./Made.codec.js";\nexport const m: Made = { title: "t" };\n`,
    );
    try {
      const made = await emitted.load("Made");
      expect(made.decodeMade({ title: "t" })).toStrictEqual({ ok: true, value: { title: "t" } });
      expect(made.encodeMade({ title: "t" })).toStrictEqual({ title: "t" });
      const given = await emitted.load("Given");
      expect(given.decodeGiven({ title: "t" }).ok).toBe(false);
    } finally {
      emitted.cleanup();
    }
  });

  test("leaves an increment-generated key out of the type, decode and encode", async () => {
    const emitted = await emitModules(
      [
        {
          "object.entity": {
            name: "Event",
            children: [
              { "field.long": { name: "seq", "@required": true } },
              { "field.string": { name: "type", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": ["seq"], "@generation": "increment" } },
            ],
          },
        },
      ],
      { databaseKeys: "omit" },
      `import type { Event } from "./Event.codec.js";\nexport const e: Event = { type: "a" };\n`,
    );
    try {
      const mod = await emitted.load("Event");
      expect(mod.decodeEvent({ type: "a" })).toStrictEqual({ ok: true, value: { type: "a" } });
      expect(mod.decodeEvent({ seq: 7, type: "a" })).toStrictEqual({ ok: true, value: { type: "a" } });
      expect(mod.encodeEvent({ seq: 7, type: "a" })).toStrictEqual({ type: "a" });
      expect(mod.parseEventKeyValue("type=a").value).toStrictEqual({ type: "a" });
      expect(mod.formatEventKeyValue({ type: "a" })).not.toContain("seq");
    } finally {
      emitted.cleanup();
    }
  });

  test("keeps an assigned key", async () => {
    const emitted = await emitModules(
      [
        {
          "object.entity": {
            name: "Item",
            children: [
              { "field.string": { name: "id", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "assigned" } },
            ],
          },
        },
      ],
      { databaseKeys: "omit" },
      `import type { Item } from "./Item.codec.js";\nexport const i: Item = { id: "a" };\n`,
    );
    try {
      const mod = await emitted.load("Item");
      expect(mod.decodeItem({ id: "a" })).toStrictEqual({ ok: true, value: { id: "a" } });
      expect(mod.decodeItem({}).ok).toBe(false);
      expect(mod.encodeItem({ id: "a" })).toStrictEqual({ id: "a" });
    } finally {
      emitted.cleanup();
    }
  });

  test("applies to TPH variants", async () => {
    const emitted = await emitModules(
      [
        {
          "object.entity": {
            name: "BaseEvent",
            abstract: true,
            "@discriminator": "type",
            children: [
              { "field.string": { name: "type", "@required": true } },
              { "field.long": { name: "seq", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": ["seq"], "@generation": "increment" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "CreatedEvent",
            extends: "acme::opts::BaseEvent",
            "@discriminatorValue": "created",
            children: [{ "field.string": { name: "name", "@required": true } }],
          },
        },
      ],
      { databaseKeys: "omit" },
      `import type { BaseEvent } from "./BaseEvent.codec.js";\nexport const e: BaseEvent = { type: "created", name: "n" };\n`,
    );
    try {
      const mod = await emitted.load("BaseEvent");
      const decoded = mod.decodeBaseEvent({ seq: 1, type: "created", name: "n" });
      expect(decoded).toStrictEqual({ ok: true, value: { type: "created", name: "n" } });
      expect(mod.encodeBaseEvent(decoded.value)).toStrictEqual({ type: "created", name: "n" });
    } finally {
      emitted.cleanup();
    }
  });
});

describe("optionalFields: omit", () => {
  test("leaves absent and null values out of decode, encode, rewrite and key=value text", async () => {
    const emitted = await emitModules(
      [
        {
          "object.value": {
            name: "Config",
            children: [
              { "field.string": { name: "name", "@required": true } },
              { "field.string": { name: "description" } },
              { "field.int": { name: "count" } },
              { "field.string": { name: "status", "@default": "active" } },
            ],
          },
        },
        {
          "object.value": {
            name: "Flags",
            children: [{ "field.string": { name: "label" } }, { "field.int": { name: "level", "@default": 0 } }],
          },
        },
      ],
      { optionalFields: "omit" },
      `import type { Config } from "./Config.codec.js";\nexport const c: Config = { name: "n", status: "s" };\n`,
    );
    try {
      const config = await emitted.load("Config");
      const bare = { name: "n", status: "active" };
      expect(config.decodeConfig({ name: "n", description: null })).toStrictEqual({ ok: true, value: bare });
      expect(config.encodeConfig(bare)).toStrictEqual(bare);
      expect(config.rewriteConfig({ name: "n" }, {})).toStrictEqual({ ok: true, value: { name: "n" } });
      expect(config.parseConfigKeyValue("name=n")).toStrictEqual({ ok: true, value: bare, issues: [] });
      expect(config.parseConfigKeyValue("name=n\ncount=2").value).toStrictEqual({ ...bare, count: 2 });
      expect(config.formatConfigKeyValue(bare)).not.toMatch(/description|count/);

      const flags = await emitted.load("Flags");
      expect(flags.parseFlagsKeyValue("")).toStrictEqual({ ok: true, value: { level: 0 }, issues: [] });
      expect(flags.parseFlagsKeyValue("label=x").value).toStrictEqual({ label: "x", level: 0 });
    } finally {
      emitted.cleanup();
    }
  });

  test("applies to nested objects, object arrays and jsonb fields", async () => {
    const emitted = await emitModules(
      [
        {
          "object.value": {
            name: "Parent",
            children: [
              { "field.string": { name: "id", "@required": true } },
              { "field.object": { name: "inner", "@objectRef": "Child" } },
              { "field.object": { name: "children", "@objectRef": "Child", isArray: true } },
              { "field.string": { name: "payload", "@dbColumnType": "jsonb" } },
            ],
          },
        },
        {
          "object.value": {
            name: "Child",
            children: [
              { "field.string": { name: "name", "@required": true } },
              { "field.string": { name: "note" } },
            ],
          },
        },
      ],
      { optionalFields: "omit" },
      `import type { Parent } from "./Parent.codec.js";\nexport const p: Parent = { id: "a", inner: { name: "n" } };\n`,
    );
    try {
      const mod = await emitted.load("Parent");
      expect(mod.decodeParent({ id: "a", inner: null, payload: null })).toStrictEqual({ ok: true, value: { id: "a" } });
      expect(mod.encodeParent({ id: "a" })).toStrictEqual({ id: "a" });

      const full = { id: "a", inner: { name: "i" }, children: [{ name: "c" }], payload: { k: 1 } };
      const sparse = { ...full, inner: { name: "i", note: null }, children: [{ name: "c", note: null }] };
      expect(mod.decodeParent(sparse)).toStrictEqual({ ok: true, value: full });
      expect(mod.encodeParent(full)).toStrictEqual(full);
    } finally {
      emitted.cleanup();
    }
  });
});

describe("both options omit: a file without database keys or absent optional fields", () => {
  const children = [
    {
      "object.entity": {
        name: "Entry",
        abstract: true,
        "@discriminator": "kind",
        children: [
          { "field.uuid": { name: "id", "@required": true } },
          { "field.string": { name: "kind", "@required": true } },
          { "field.string": { name: "title" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "uuid" } },
        ],
      },
    },
    {
      "object.entity": {
        name: "Noted",
        extends: "acme::opts::Entry",
        "@discriminatorValue": "noted",
        children: [
          { "field.string": { name: "note" } },
          { "field.object": { name: "inner", "@objectRef": "Detail" } },
          { "field.object": { name: "items", "@objectRef": "Detail", isArray: true } },
          { "field.map": { name: "labels", "@valueType": "string" } },
          { "field.string": { name: "payload", "@dbColumnType": "jsonb" } },
        ],
      },
    },
    {
      "object.entity": {
        name: "Closed",
        extends: "acme::opts::Entry",
        "@discriminatorValue": "closed",
        children: [{ "field.string": { name: "reason" } }],
      },
    },
    {
      "object.value": {
        name: "Detail",
        children: [{ "field.string": { name: "name", "@required": true } }, { "field.string": { name: "hint" } }],
      },
    },
  ];
  const opts: RecordCodecFileOptions = { databaseKeys: "omit", optionalFields: "omit" };

  test("decodeLines then encode gives back the same bytes", async () => {
    const emitted = await emitModules(
      children,
      opts,
      `import type { Entry } from "./Entry.codec.js";
import { rewriteNoted } from "./Noted.codec.js";
export const e: Entry = { kind: "closed" };
// @ts-expect-error an optional member is absent, never undefined
export const u: Entry = { kind: "closed", title: undefined };
export const r = rewriteNoted({}, { title: null, note: null, inner: null, items: null, labels: null, payload: null });
// @ts-expect-error a required member cannot be cleared
export const k = rewriteNoted({}, { kind: null });
`,
    );
    try {
      const entry = await emitted.load("Entry");
      const rt = await import(pathToFileURL(join(emitted.dir, "_codec.ts")).href);
      const text = [
        '{"kind":"noted","inner":{"name":"a"},"items":[{"name":"b","hint":"h"},{"name":"c"}],"payload":{"z":1,"a":[null]}}',
        '{"kind":"noted","title":"t","note":"n","labels":{"k":"v"}}',
        '{"kind":"closed"}',
        "",
      ].join("\n");
      const read = rt.decodeLines(text, entry.decodeEntry);
      expect(read.issues).toStrictEqual([]);
      expect(read.records.map((r: unknown) => `${JSON.stringify(entry.encodeEntry(r))}\n`).join("")).toBe(text);
      expect(JSON.stringify(entry.encodeEntry({ kind: "noted", payload: null }))).toBe('{"kind":"noted"}');
    } finally {
      emitted.cleanup();
    }
  });

  test("rewrite takes out a field changed to null and keeps everything else", async () => {
    const emitted = await emitModules(children, opts, "export {};\n");
    try {
      const noted = await emitted.load("Noted");
      const source = {
        id: "not-read",
        kind: "noted",
        extra: 1,
        title: "t",
        note: "n",
        inner: { name: "a", unknown: true },
        items: [{ name: "b" }],
        labels: { k: "v" },
        payload: { z: 1 },
      };
      const cleared = noted.rewriteNoted(source, {
        title: null,
        note: null,
        inner: null,
        items: null,
        labels: null,
        payload: null,
      });
      expect(JSON.stringify(cleared.value)).toBe('{"id":"not-read","kind":"noted","extra":1}');
      expect(JSON.stringify(noted.rewriteNoted(source, {}).value)).toBe(JSON.stringify(source));
      expect(JSON.stringify(noted.rewriteNoted(source, { note: undefined }).value)).toBe(JSON.stringify(source));
      expect(JSON.stringify(noted.rewriteNoted(source, { note: "m" }).value)).toBe(
        JSON.stringify({ ...source, note: "m" }),
      );
    } finally {
      emitted.cleanup();
    }
  });

  test("key=value text with a missing optional field formats back to the same bytes", async () => {
    const emitted = await emitModules(
      [
        {
          "object.value": {
            name: "Config",
            children: [
              { "field.string": { name: "name", "@required": true } },
              { "field.string": { name: "description" } },
              { "field.int": { name: "count" } },
            ],
          },
        },
      ],
      opts,
      "export {};\n",
    );
    try {
      const config = await emitted.load("Config");
      const text = "name=n\ncount=2\n";
      const parsed = config.parseConfigKeyValue(text);
      expect(parsed.issues).toStrictEqual([]);
      expect(config.formatConfigKeyValue(parsed.value)).toBe(text);
    } finally {
      emitted.cleanup();
    }
  });
});

test("both options at their default give the golden files unchanged", async () => {
  for (const [name, opts] of [["fleet-ledger", {}], ["idle-exit", { keys: "snake_case" }]] as const) {
    const root = await loadMetaJson(readFileSync(join(FIXTURES, name, "meta.json"), "utf8"));
    const emitted = await emitCodecs(root, { ...opts, databaseKeys: "include", optionalFields: "null" });
    try {
      assertMatchesGolden(name, emitted.files);
    } finally {
      emitted.cleanup();
    }
  }
});
