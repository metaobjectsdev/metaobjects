// The check that every language has an answer for every feature (scripts/port-answers.mjs,
// ADR-0078). A language's answer comes from its own test run, so what is pinned here is which
// combinations of proof lines and gaps stop, and that nobody can type the answer "works".
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadCapabilityList } from "../server/typescript/packages/sdk/src/agent-context/capabilities.js";
import { buildPortAnswers } from "./build-port-answers.js";
import { parseWord } from "./lib/port-messages.js";
import { buildPages, DIFFERENCES_PAGE, type PageInput, renderCorpora, renderDifferences, renderReadmeTable } from "./lib/port-page.js";
import { answerFor, expandProof, type Gap, gapProblems, joinAnswers, readProofLines, unnamedCases, unnamedFolders, unprovedRows } from "./port-answers.mjs";

const created: string[] = [];
afterAll(() => { for (const d of created) rmSync(d, { recursive: true, force: true }); });

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "port-answers-"));
  created.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

const CORPUS = {
  "template/README.md": "",
  "template/shared.json": "{}",
  "template/root/meta.json": "{}",
  "template/docs-view/meta.json": "{}",
  "api/append-only/meta.json": "{}",
  "api/append-only/scenarios/create-201.yaml": "",
  "api/append-only/scenarios/delete-405.yaml": "",
  "migrations/add-column.yaml": "",
  "migrations/states/one.json": "{}",
  "list-query/cases.json": JSON.stringify({ cases: [{ name: "eq" }, { name: "in" }] }),
  "naming/expected.json": "{}",
  "decimal/vectors.json": JSON.stringify({ $comment: "why", format: [1], parse: [2] }),
};

describe("which cases a proof pattern names", () => {
  const fixtures = tree(CORPUS);

  test("the case folders, not the shared files beside them", () => {
    expect(expandProof(fixtures, "template/*")).toEqual(["template/docs-view", "template/root"]);
  });
  test("the case files of a folder that holds only files", () => {
    expect(expandProof(fixtures, "api/append-only/scenarios/*")).toEqual([
      "api/append-only/scenarios/create-201", "api/append-only/scenarios/delete-405",
    ]);
  });
  test("files of one extension, where folders sit beside them", () => {
    expect(expandProof(fixtures, "migrations/*.yaml")).toEqual(["migrations/add-column"]);
  });
  test("a prefix", () => {
    expect(expandProof(fixtures, "template/docs-*")).toEqual(["template/docs-view"]);
  });
  test("the named entries of a case file", () => {
    expect(expandProof(fixtures, "list-query/cases.json#*")).toEqual(["list-query/cases#eq", "list-query/cases#in"]);
  });
  test("a case file with no list of cases has its own keys as entries, and never its comment", () => {
    expect(expandProof(fixtures, "decimal/vectors.json#*")).toEqual(["decimal/vectors#format", "decimal/vectors#parse"]);
  });
  test("one whole file", () => {
    expect(expandProof(fixtures, "naming/expected.json")).toEqual(["naming/expected"]);
  });
  test("a line of a language's own test stands for itself, with no file behind it", () => {
    expect(expandProof(fixtures, "own/extractor")).toEqual(["own/extractor"]);
    expect(expandProof(fixtures, "own/*")).toEqual([]);
    expect(unnamedCases(fixtures, ["own/extractor"])).toEqual([]);
  });
  test("nothing, when nothing is there", () => {
    expect(expandProof(fixtures, "gone/*")).toEqual([]);
    expect(expandProof(fixtures, "naming/gone.json")).toEqual([]);
  });
  test("a new case beside a named one is reported until a row names it", () => {
    expect(unnamedCases(fixtures, ["template/root"])).toEqual(["template/docs-view"]);
    expect(unnamedCases(fixtures, ["template/root", "template/docs-*"])).toEqual([]);
    expect(unnamedCases(fixtures, ["template/root"], ["template/docs-view"])).toEqual([]);
  });
  test("a folder a pattern goes into is a corpus of its own, not a case", () => {
    expect(unnamedCases(fixtures, ["template/root", "template/docs-view/meta.json"])).toEqual([]);
  });
});

const CASES = ["t/a", "t/b"];
const answer = (passed: string[], gap?: object) =>
  answerFor({ id: "template", language: "rust", cases: CASES, passed: new Set(passed), gap: gap as never });

describe("the answer for one feature in one language", () => {
  test("every case passed and no gap: works", () => {
    expect(answer(CASES)).toEqual({ state: "works" });
  });
  test("a hidden gap stops, naming the feature and the language", () => {
    expect(answer([]).problem).toBe(
      "template: no answer for rust. 0 of 2 shared cases passed in rust, first not run: t/a. Run them, or write why not under gaps.");
  });
  test("a written gap is the answer", () => {
    expect(answer([], { state: "missing", why: "Not built." })).toEqual({ state: "missing" });
  });
  test("a gap whose cases all passed is out of date", () => {
    expect(answer(CASES, { state: "missing", why: "Not built." }).problem).toBe(
      "template: rust is listed as missing, but 2 of 2 shared cases passed in rust. Remove the gap.");
  });
  test("partly must name exactly the cases that did not run", () => {
    expect(answer(["t/a"], { state: "partly", why: "No b.", without: ["t/b"] })).toEqual({ state: "partly" });
    expect(answer(["t/a"], { state: "partly", why: "No b.", without: ["t/a"] }).problem).toBe(
      "template: rust is listed as partly, but the cases that did not run are not the ones listed: t/b");
  });
  test("nobody can type partly where no case passed", () => {
    expect(answer([], { state: "partly", why: "Some.", without: CASES }).problem).toBe(
      "template: rust is listed as partly, but no shared case passed in rust. List it as missing, refused or untested.");
  });
  test("a missing feature with some cases passing is partly there", () => {
    expect(answer(["t/a"], { state: "missing", why: "Not built." }).problem).toContain("1 of 2 shared cases passed");
  });
});

describe("a language that ships none of the feature's generators", () => {
  const without = (passed: string[], gap?: object) =>
    answerFor({ id: "grids", language: "rust", cases: CASES, passed: new Set(passed), gap: gap as never, ungenerated: true });

  test("does not work, even when every shared case passed", () => {
    expect(without(CASES).problem).toBe(
      "grids: no answer for rust. It has no generator for the feature, or does not know its words. Write why not under gaps.");
  });
  test("a written gap is the answer, whatever its cases did", () => {
    expect(without(CASES, { state: "missing", why: "Not built." })).toEqual({ state: "missing" });
    expect(without(["t/a"], { state: "missing", why: "Not built." })).toEqual({ state: "missing" });
  });
  test("partly still names exactly the cases that did not run", () => {
    expect(without(["t/a"], { state: "partly", why: "No b.", without: ["t/b"] })).toEqual({ state: "partly" });
    expect(without(["t/a"], { state: "partly", why: "No b.", without: ["t/a"] }).problem).toContain("not the ones listed");
  });
  test("is read from the generator inventory", () => {
    const { rows } = buildPortAnswers(join(import.meta.dirname, ".."), {
      sections: [], unlisted: {}, noCapability: {}, uncoveredRequirements: {},
      rows: [{ id: "grids", capability: "Grids", generators: ["grid"] }, { id: "types", capability: "Types" }],
    });
    expect(rows[0]?.ungenerated).toEqual(["csharp", "java", "kotlin", "python", "rust"]);
    expect(rows[1]?.ungenerated).toBeUndefined();
  });
  test("is read from the type registry too, for words it leaves a language out of", () => {
    const { rows } = buildPortAnswers(join(import.meta.dirname, ".."), {
      sections: [], unlisted: {}, noCapability: {}, uncoveredRequirements: {},
      rows: [{ id: "text-view", capability: "A text view", types: ["view.text"] }],
    });
    expect(rows[0]?.ungenerated).toEqual(["csharp", "java", "kotlin", "python", "rust"]);
  });
});

describe("what a gap may say", () => {
  test("nobody can write works", () => {
    expect(gapProblems("template", "rust", { state: "works", why: "It does." })).toEqual([
      'template: "works" cannot be written for rust. Only a test run gives that answer.',
    ]);
  });
  test("a reason is required, and so is a known state", () => {
    expect(gapProblems("template", "rust", { state: "missing", why: " " })).toEqual(["template: rust has a gap with no reason"]);
    expect(gapProblems("template", "rust", { state: "maybe", why: "x" })[0]).toContain('unknown state "maybe"');
  });
  test("only partly lists cases, and it must", () => {
    expect(gapProblems("template", "rust", { state: "partly", why: "x" })[0]).toContain("without");
    expect(gapProblems("template", "rust", { state: "missing", why: "x", without: ["t/a"] })[0]).toContain("without");
  });
  test("a complete gap has no problems", () => {
    expect(gapProblems("template", "rust", { state: "missing", why: "Not built." })).toEqual([]);
  });
});

describe("the proof lines a test run left", () => {
  test("read from every artifact folder, per language", () => {
    const dir = tree({ "a/rust.tsv": "rust\tt/a\n", "b/deep/rust.tsv": "rust\tt/a\nrust\tt/b\n", "b/java.tsv": "kotlin\tt/a\n" });
    const { passed, problems } = readProofLines(dir, new Set(CASES));
    expect(problems).toEqual([]);
    expect([...(passed.get("rust") ?? [])].sort()).toEqual(CASES);
    expect([...(passed.get("kotlin") ?? [])]).toEqual(["t/a"]);
    expect(passed.get("java")).toBeUndefined();
  });
  test("a line naming no known case or language is an error, never ignored", () => {
    const dir = tree({ "x.tsv": "rust\tt/typo\ngo\tt/a\nrust t/a\n" });
    expect(readProofLines(dir, new Set(CASES)).problems).toHaveLength(3);
  });
});

describe("a proof line of a folder that holds no feature's cases", () => {
  test("is ignored, and one beside it is still an error", () => {
    const dir = tree({ "x.tsv": "rust\twriter/a\nrust\twriters/a\n" });
    const { passed, problems } = readProofLines(dir, new Set(CASES), ["writer"]);
    expect(problems).toHaveLength(1);
    expect(passed.size).toBe(0);
  });
});

describe("the whole list joined with one run", () => {
  const row = (gaps: object) => ({ id: "template", capability: "Templates", cases: CASES, gaps: gaps as never });
  const ran = (entries: Record<string, string[]>) => new Map(Object.entries(entries).map(([k, v]) => [k, new Set(v)]));

  test("only the languages that ran are judged", () => {
    const { problems, answers } = joinAnswers([row({})], ran({ java: CASES }), ["java"]);
    expect(problems).toEqual([]);
    expect(answers.get("template")).toEqual({ java: "works" });
  });
  test("a language that ran and left no proof line stops", () => {
    expect(joinAnswers([], ran({}), ["rust"]).problems).toEqual(["rust: its tests ran, but left no proof lines"]);
  });
  test("Kotlin answering through Java has Java's answer, whatever it is", () => {
    const answer = (gaps: Record<string, Gap>, java: string[]) =>
      joinAnswers([row({ ...gaps, kotlin: { through: "java" } })], ran({ java, kotlin: ["x"] }), ["java", "kotlin"]);
    expect(answer({}, CASES).answers.get("template")).toEqual({ java: "works", kotlin: "works" });
    const partly = { state: "partly", why: "Not run.", without: CASES.slice(1) };
    expect(answer({ java: partly }, CASES.slice(0, 1)).answers.get("template")).toEqual({ java: "partly", kotlin: "partly" });
    expect(answer({}, CASES.slice(0, 1)).problems).toContain(
      "template: kotlin answers through java, which has no right answer itself.");
  });
  test("Java's run does not give Kotlin a generator Kotlin does not ship", () => {
    const only = { ...row({ kotlin: { through: "java" } }), ungenerated: ["kotlin"] };
    const { answers, problems } = joinAnswers([only], ran({ java: CASES, kotlin: ["x"] }), ["java", "kotlin"]);
    expect(problems).toEqual([
      "template: no answer for kotlin. It has no generator for the feature, or does not know its words. Write why not under gaps.",
    ]);
    expect(answers.get("template")).toEqual({ java: "works" });
  });
  test("Kotlin may take single cases from Java's run, and needs its own run for the rest", () => {
    const answer = (gap: Gap, java: string[], kotlin: string[]) =>
      joinAnswers([row({ kotlin: gap })], ran({ java: [...java, "x"], kotlin: [...kotlin, "x"] }), ["kotlin"]);
    const second: Gap = { through: "java", cases: ["t/b"] };
    expect(answer(second, CASES, ["t/a"]).answers.get("template")).toEqual({ kotlin: "works" });
    expect(answer(second, CASES, []).problems[0]).toContain("no answer for kotlin. 1 of 2 shared cases passed in kotlin, first not run: t/a");
    expect(answer(second, ["t/a"], ["t/a"]).problems[0]).toContain("first not run: t/b");
    const partly: Gap = { ...second, state: "partly", why: "Not run.", without: ["t/a"] };
    expect(answer(partly, CASES, []).answers.get("template")).toEqual({ kotlin: "partly" });
  });
  test("a gap a user has to be told of needs the line of the test that asked for it", () => {
    const missing = { rust: { state: "missing", why: "Not built." } };
    const told = { ...row(missing), asks: ["rust"] };
    expect(joinAnswers([told], ran({ rust: ["asks/template"] }), ["rust"]).problems).toEqual([]);
    expect(joinAnswers([told], ran({ rust: ["x"] }), ["rust"]).problems).toEqual([
      expect.stringMatching(/^template: rust has a message for this feature, and no test asked its tool/),
    ]);
    expect(joinAnswers([told], ran({ java: CASES }), ["java"]).problems).toEqual([]);
  });
});

describe("a row that names no test case", () => {
  const bare = { id: "new", capability: "A feature", cases: [], gaps: {} };

  test("stops, unless it is a pack's", () => {
    expect(unprovedRows([bare])).toEqual([expect.stringMatching(/^new: .*under proof/)]);
    expect(unprovedRows([{ ...bare, pack: "aws" }])).toEqual([]);
  });
  test("a pack no row names, a pack that is gone, and a pack's row with a proof each stop", () => {
    const { problems } = buildPortAnswers(join(import.meta.dirname, ".."), {
      sections: [], unlisted: {}, noCapability: {}, uncoveredRequirements: {},
      rows: [
        { id: "gone", capability: "Gone", pack: "no-such-pack" },
        { id: "both", capability: "Both", pack: "cloudflare", proof: ["own/x"] },
      ],
    });
    expect(problems).toContain('gone: names the pack "no-such-pack", which does not exist');
    expect(problems).toContain("both: a pack is no language's own, so its row has no proof and no gaps");
    expect(problems.filter((p) => p.startsWith("packs/")).length).toBeGreaterThan(0);
    expect(problems).not.toContain("packs/cloudflare: a pack that no row of the list names");
  });
  test("a new TypeScript-only generator with neither proof nor gaps stops the offline gate", () => {
    const { problems } = buildPortAnswers(join(import.meta.dirname, ".."), {
      sections: [], unlisted: {}, noCapability: {}, uncoveredRequirements: {},
      rows: [{ id: "new-generator", capability: "A new generator", generators: ["prisma-schema"] }],
    });
    expect(problems.filter((p) => p.startsWith("new-generator:"))).toEqual([expect.stringContaining("under proof")]);
  });
});

describe("answering through another language", () => {
  test("only Kotlin, and only through Java", () => {
    expect(gapProblems("t", "kotlin", { through: "java" })).toEqual([]);
    expect(gapProblems("t", "rust", { state: "missing", why: "x", cases: ["t/a"] })[0]).toContain("only a gap that answers through java");
    expect(gapProblems("t", "kotlin", { through: "java", state: "missing", why: "x" })[0]).toContain("must name the cases");
    expect(gapProblems("t", "kotlin", { through: "java", cases: ["t/a"], state: "missing" })).toEqual(["t: kotlin has a gap with no reason"]);
    expect(gapProblems("t", "rust", { through: "java" })[0]).toContain("only kotlin may answer through java");
    expect(gapProblems("t", "kotlin", { through: "typescript" })[0]).toContain("only kotlin may answer through java");
  });
});

describe("a shared test folder no row names", () => {
  test("a corpus and a nested scenarios folder are each found", () => {
    const fixtures = tree(CORPUS);
    expect(unnamedFolders(fixtures, ["template/*", "migrations/*.yaml", "list-query/cases.json#*"], ["naming", "decimal"]))
      .toEqual(["api/append-only/scenarios"]);
    expect(unnamedFolders(fixtures, ["template/*", "api/append-only/scenarios/*"], []))
      .toEqual(["decimal", "list-query", "migrations", "naming"]);
  });
});

describe("a proof pattern that leaves a case out", () => {
  const REPO = join(import.meta.dirname, "..");
  const LEFT_OUT = "conformance/api-docs-cross-port";
  const build = (...proofs: string[][]) => buildPortAnswers(REPO, {
    sections: [], unlisted: {}, noCapability: {}, uncoveredRequirements: {},
    rows: proofs.map((proof, i) => ({ id: `row-${i}`, capability: "A feature", proof })),
  });
  const about = (problems: string[], id: string) => problems.filter((p) => p.startsWith(`${id}:`));

  test("takes it from the row, and another row must name it", () => {
    const alone = build(["conformance/*", `!${LEFT_OUT}`]);
    expect(alone.rows[0]?.cases).not.toContain(LEFT_OUT);
    expect(about(alone.problems, LEFT_OUT)).toEqual([`${LEFT_OUT}: a new shared test case that no row of the list names`]);
    const shared = build(["conformance/*", `!${LEFT_OUT}`], [LEFT_OUT]);
    expect(shared.rows[1]?.cases).toEqual([LEFT_OUT]);
    expect(about(shared.problems, LEFT_OUT)).toEqual([]);
  });
  test("a name that is no case is a mistake", () => {
    expect(about(build(["conformance/*", "!conformance/no-such-case"]).problems, "row-0"))
      .toEqual(["row-0: its proof names no test case: conformance/no-such-case"]);
  });
});

describe("naming many unproved cases at once", () => {
  const gapOf = (without: string[]) => buildPortAnswers(join(import.meta.dirname, ".."), {
    sections: [], unlisted: {}, noCapability: {}, uncoveredRequirements: {},
    rows: [{
      id: "row", capability: "A feature", proof: ["wire-conformance/config-blocks.json#*", "codegen-noop/*"],
      gaps: { rust: { state: "partly", why: "It is not run.", without, quiet: "It is a test." } },
    }],
  });

  test("a star becomes the feature's cases it stands for, and only those", () => {
    const { rows, problems } = gapOf(["codegen-noop/*"]);
    const cases = rows[0]?.cases.filter((c) => c.startsWith("codegen-noop/")) ?? [];
    expect(cases.length).toBeGreaterThan(1);
    expect(rows[0]?.gaps["rust"]?.without).toEqual(cases);
    expect(problems.filter((p) => p.startsWith("row:"))).toEqual([]);
  });
  test("a name that is no case of the feature is a mistake", () => {
    expect(gapOf(["codegen-noop/*", "conformance/abstract"]).problems)
      .toContain("row: rust lists a case under without that is not one of the feature's: conformance/abstract");
  });
});

describe("what a user is told about a feature their language lacks", () => {
  const PAGE = "https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/language-differences.md#row";
  const build = (row: object) => buildPortAnswers(join(import.meta.dirname, ".."), {
    sections: [], unlisted: {}, noCapability: {}, uncoveredRequirements: {},
    rows: [{ id: "row", capability: "Stored procedures", proof: ["codegen-noop/*"], ...row }],
  });
  const silent = (row: object) => build(row).problems.filter((p) => p.startsWith("row:") && p.includes("says nothing to a user"));
  const missing = { state: "missing", why: "Nobody wrote it.", instead: "Write it by hand." };

  test("a gap its tool is silent about stops, until it tells or says why it is quiet", () => {
    expect(silent({ gaps: { rust: missing } })).toHaveLength(1);
    expect(silent({ gaps: { rust: { ...missing, quiet: "The build stops." } } })).toEqual([]);
    expect(silent({ quiet: "The build stops.", gaps: { rust: missing } })).toEqual([]);
    expect(silent({ quiet: " ", gaps: { rust: missing } })).toHaveLength(1);
    expect(silent({ gaps: { rust: { ...missing, tells: ["tenancy"] } } })).toEqual([]);
    expect(silent({ gaps: { rust: { state: "untested", why: "It is not run." } } })).toEqual([]);
  });
  test("a generator only another language ships is told without a word in the list", () => {
    const { messages, rows, problems } = build({ generators: ["callable"], gaps: { rust: missing } });
    expect(problems.filter((p) => p.startsWith("row:"))).toEqual([]);
    expect(messages["rust"]?.generators["callable"]).toBe(
      `the generator "callable" is not available in Rust. Nobody wrote it. It works in TypeScript and C#. Instead: write it by hand. All differences: ${PAGE}`);
    expect(messages["typescript"]?.generators).toEqual({});
    expect(rows[0]?.asks).toContain("rust");
    expect(rows[0]?.asks).not.toContain("typescript");
  });
  test("where the language has another generator for it, that one is named", () => {
    const { messages } = build({ generators: ["queries", "repository"] });
    expect(messages["rust"]?.generators["queries"]).toBe(
      `the generator "queries" is not available in Rust. It works in TypeScript. Instead: use the Rust generator \`repository\`. All differences: ${PAGE}`);
  });
  test("a setting warns, or stops where the language refuses the feature", () => {
    const partly = { state: "partly", why: "Only the routes have it.", without: ["codegen-noop/rules"], tells: ["timers.generate"] };
    const { messages } = build({ gaps: { rust: partly, python: { state: "refused", why: "It stops.", tells: ["timers.generate"] } } });
    expect(messages["rust"]?.settings["timers.generate"]).toContain('the setting "timers.generate" in .metaobjects/config.json is only partly available in Rust. Only the routes have it. It works in');
    expect(messages["python"]?.stops["timers.generate"]).toContain("is not available in Python. It stops. It works in TypeScript, C#, Java and Kotlin, and partly in Rust.");
  });
  test("Kotlin says what Java says when it answers through Java", () => {
    const { messages } = build({ gaps: { java: { ...missing, tells: ["tenancy"] }, kotlin: { through: "java" } } });
    expect(messages["kotlin"]?.settings["tenancy"]).toContain("is not available in Kotlin. Nobody wrote it. It works in TypeScript, C#, Python and Rust.");
  });
  test("a model word names the objects that use it, and a word nobody registered stops", () => {
    const { messages } = build({ gaps: { rust: { ...missing, tells: ["source.rdb[@kind=storedProc]"] } } });
    expect(messages["rust"]?.words).toEqual([{
      match: [{ type: "source", subType: "rdb", attr: "kind", value: "storedProc" }],
      message: expect.stringContaining("{object} uses a feature that is not available in Rust: stored procedures. Nobody wrote it."),
    }]);
    expect(build({ gaps: { rust: { ...missing, tells: ["source.nowhere", "timers.nothing"] } } }).problems.filter((p) => p.includes("no setting and no word")))
      .toHaveLength(2);
  });
  test("a word may ask for an attribute, for a value, or for its absence", () => {
    expect(parseWord("relationship.*[!@through]")).toEqual({ type: "relationship", without: "through" });
    expect(parseWord("field.string[@storage]")).toEqual({ type: "field", subType: "string", attr: "storage" });
    expect(parseWord("source")).toBeUndefined();
  });
  test("a gap cannot both tell and be quiet, and an untested one tells nothing", () => {
    expect(gapProblems("t", "rust", { ...missing, tells: ["tenancy"], quiet: "x" })[0]).toContain("both tells and quiet");
    expect(gapProblems("t", "rust", { state: "untested", why: "x", tells: ["tenancy"] })[0]).toContain("is not told to a user");
  });
});

describe("the public tables of features by language", () => {
  const names = { typescript: "TypeScript", csharp: "C#", java: "Java", kotlin: "Kotlin", python: "Python", rust: "Rust" };
  const listed = [
    { id: "eq-filter", capability: "The equals filter", section: "s", requirements: [] },
    { id: "calls", capability: "Stored | procedures", section: "s", requirements: [] },
    { id: "words", capability: "New words", section: "s", loadsOnly: true, requirements: [] },
    { id: "aws", capability: "Terraform", pack: "aws", requirements: [] },
  ];
  const input: PageInput = {
    names,
    list: { sections: [{ id: "s", title: "Queries" }], rows: listed } as unknown as PageInput["list"],
    rows: [
      { id: "eq-filter", capability: "The equals filter", cases: ["q/eq", "q/in"], gaps: {} },
      { id: "calls", capability: "Stored | procedures", cases: ["q/proc", "q/table", "own/calls"], gaps: {
        java: { state: "missing", why: "No code is written.", instead: "Call it yourself." }, kotlin: { through: "java" },
        python: { state: "partly", why: "Only a procedure.", without: ["q/table"] },
        rust: { state: "untested", why: "No test runs it." },
      } },
      { id: "words", capability: "New words", cases: [], gaps: {} },
      { id: "aws", capability: "Terraform", cases: [], gaps: {}, pack: "aws" },
    ],
  };
  const page = renderDifferences(input).split("\n");

  test("every feature has one answer in each of the six languages", () => {
    expect(page).toContain('| <a id="eq-filter"></a>The equals filter | Works | Works | Works | Works | Works | Works |');
    expect(page).toContain("| [Stored \\| procedures](#calls) | Works | Works | Missing | Missing | Partly | Not tested |");
    expect(page.find((l) => l.includes('id="words"'))).toContain("Reads the model | Reads the model");
  });
  test("every gap has its reason, once for the languages that share it, Kotlin with Java's", () => {
    expect(page).toContain("  - Missing in Java and Kotlin: No code is written. Call it yourself.");
    expect(page).toContain("  - Partly in Python: Only a procedure.");
    expect(page).toContain("  - Not tested in Rust: No test runs it.");
  });
  test("a pack stands outside the tables", () => {
    expect(page).toContain('- <a id="aws"></a>Terraform');
  });
  test("the README's table links each feature to the page, and stops on one the list does not have", () => {
    expect(renderReadmeTable(input, ["calls"])).toContain(`](${DIFFERENCES_PAGE}#calls) | Works | Works | Missing |`);
    expect(() => renderReadmeTable(input, ["gone"])).toThrow("gone");
  });
  test("the shared tests count what each language passes, never its own test's line", () => {
    expect(renderCorpora(input).split("\n").slice(2)).toEqual(["| `q/` | all 4 | all 4 | 2 of 4 | 2 of 4 | 3 of 4 | 2 of 4 |"]);
  });

  test("the page has a place for every feature, and for every link a tool prints", () => {
    const repo = join(import.meta.dirname, "..");
    const list = loadCapabilityList(join(repo, "agent-context"));
    const { rows, messages } = buildPortAnswers(repo, list);
    const text = buildPages(repo, { list, rows, names }).find(([path]) => path === DIFFERENCES_PAGE)![1];
    const places = [...text.matchAll(/<a id="([^"]+)">/g)].map((m) => m[1]!);
    expect(places.toSorted()).toEqual(list.rows.map((r) => r.id).toSorted());
    const links = [...JSON.stringify(messages).matchAll(/language-differences\.md#([a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter((id) => !places.includes(id))).toEqual([]);
  });
});

describe("the command the last pull-request job runs", () => {
  const LIST = "agent-context/shared/generated/port-answers.json";
  const row = (gaps: object) => ({ id: "template", capability: "Templates", cases: CASES, gaps });
  const run = (rows: object[] | undefined, proof: Record<string, string>, ports: string) => {
    const root = tree({
      ...(rows === undefined ? {} : { [LIST]: JSON.stringify({ noFeature: ["writer"], rows }) }),
      ...Object.fromEntries(Object.entries(proof).map(([k, v]) => [`proof/${k}`, v])),
    });
    const r = spawnSync("node", [join(import.meta.dirname, "port-answers.mjs"), "--root", root, "--proof", join(root, "proof"), "--ports", ports], { encoding: "utf8" });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const all = (language: string) => CASES.map((c) => `${language}\t${c}\n`).join("");

  test("passes when every language that ran proved every case, and says which ran", () => {
    const { code, out } = run([row({})], { "a/typescript.tsv": all("typescript"), "b/rust.tsv": `${all("rust")}rust\twriter/x\n` }, "ts rust");
    expect(out).toContain("typescript: 1 works");
    expect(out).toContain("rust: 1 works");
    expect(code).toBe(0);
  });
  test("stops on a hidden gap", () => {
    const { code, out } = run([row({})], { "rust.tsv": "rust\tt/a\n" }, "rust");
    expect(code).toBe(1);
    expect(out).toContain("template: no answer for rust. 1 of 2 shared cases passed in rust, first not run: t/b");
  });
  test("stops on a row with no proof, whatever ran", () => {
    const { code, out } = run([{ id: "new-generator", capability: "A new generator", cases: [], gaps: {} }], {}, "");
    expect(code).toBe(1);
    expect(out).toContain("new-generator: no language has an answer");
  });
  test("the java lane answers for Kotlin too", () => {
    const { code, out } = run([row({})], { "java.tsv": all("java") }, "java");
    expect(code).toBe(1);
    expect(out).toContain("kotlin: its tests ran, but left no proof lines");
  });
  test("a change that ran no language has nothing to compare", () => {
    expect(run([row({})], {}, "")).toMatchObject({ code: 0 });
  });
  test("an unknown lane, or a list it cannot read, stops", () => {
    expect(run([row({})], {}, "go").code).toBe(2);
    expect(run(undefined, { "rust.tsv": all("rust") }, "rust").code).toBe(1);
  });
});
