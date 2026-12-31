#!/usr/bin/env node
// Every language has an answer for every feature (ADR-0078).
//
// The capability list (agent-context/shared/capabilities.yaml) names, per feature, the shared test
// cases that prove it (`proof`) and, per language, why a case is not proved (`gaps`). A test runner
// writes one line per case it passed. This module joins the two: a language's answer comes from its
// own test run, and the word "works" can never be typed.
//
//   node scripts/port-answers.mjs --proof <dir> --ports "ts java"     exit 1, one line per problem
//
// Node builtins only: the final pull-request job runs it on a bare checkout.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Every language the project ships, in the order its tables use. */
export const LANGUAGES = Object.freeze(["typescript", "csharp", "java", "kotlin", "python", "rust"]);

/** The languages each port of scripts/ci-affected-ports.sh runs. Kotlin's tests are in Java's lane. */
const PORT_LANGUAGES = Object.freeze({
  ts: ["typescript"], csharp: ["csharp"], java: ["java", "kotlin"], python: ["python"], rust: ["rust"],
});

/** The list as scripts/build-port-answers.ts writes it, relative to the repository root. */
export const PORT_ANSWERS_FILE = "agent-context/shared/generated/port-answers.json";

/**
 * Starts the proof of a feature that has no shared case: a line a language's own test writes, under
 * the same name in every language that has such a test. `own/extractor` is one.
 */
const OWN = "own/";
/** Starts the line a language's test writes once its tool has named a gap to the user: `asks/template-primitive`. */
export const ASKS = "asks/";
/** The answer only a test run gives. */
export const WORKS = "works";
const PARTLY = "partly";
/** The answers a person may write, each with a reason. */
export const GAP_STATES = Object.freeze([PARTLY, "refused", "missing", "untested"]);
/** The gap states that a tool has to tell a user who asks. */
export const TOLD_STATES = Object.freeze([PARTLY, "refused", "missing"]);

/** Kotlin runs on Java's loader and Maven plugin, so there, and nowhere else, one run answers for two. */
const THROUGH = Object.freeze({ from: "kotlin", to: "java" });

/** The folder name that marks a nested corpus. */
const SCENARIOS = "scenarios";

/** Separates a case file from the named entry inside it. */
const ENTRY = "#";
const WILDCARD = "*";
const PROOF_FILE = ".tsv";
/** The key a JSON case file explains itself under. */
const COMMENT = "$comment";

/**
 * @typedef {{ state?: string, why?: string, instead?: string, without?: string[], through?: string, cases?: string[], tells?: string[], quiet?: string }} Gap
 * `tells` is what in a project asks for the feature, and `quiet` why a tool says nothing about it.
 * `cases` is the ones a `through` gap takes from the other language's run; without it, all of them.
 * `ungenerated` is the languages that ship none of the feature's generators, or that the type
 * registry leaves out of its words. `pack` is the folder
 * under `packs/` of a feature that is no language's own: every language uses it through the Node
 * tool, and its own lane tests it. `asks` is the languages whose tool has a message about the feature.
 * @typedef {{ id: string, capability: string, cases: string[], gaps: Record<string, Gap>, ungenerated?: string[], pack?: string, asks?: string[] }} Row
 * @typedef {{ state: string, problem?: undefined } | { problem: string, state?: undefined }} Answer
 */

/**
 * A language's written gap: its own, or, for Kotlin, the one it takes from Java.
 * @param {Row} row
 * @param {string} language
 * @returns {Gap | undefined}
 */
export function stated(row, language) {
  const gap = row.gaps[language];
  return gap?.state === undefined && gap?.through !== undefined ? row.gaps[gap.through] : gap;
}

/** @param {string} path */
const withoutExtension = (path) => path.replace(/\.(json|ya?ml)$/, "");

/** `*` stands for any text. @param {string} glob */
export const globPattern = (glob) =>
  new RegExp(`^${glob.split(WILDCARD).map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

/**
 * The names of a JSON case file's entries: its list of cases, or, when it holds none, its own keys
 * (`decimal-wire/vectors.json` keeps one list per direction).
 * @param {string} file
 * @returns {string[]}
 */
function entryNames(file) {
  const body = JSON.parse(readFileSync(file, "utf8"));
  const cases = Array.isArray(body) ? body : body.cases;
  if (cases === undefined) return Object.keys(body).filter((key) => key !== COMMENT);
  if (!Array.isArray(cases)) throw new Error(`${file}: "cases" is not a list`);
  return cases.map((c, i) => {
    const name = c?.name ?? c?.id;
    if (typeof name !== "string") throw new Error(`${file}: case ${i} has no name`);
    return name;
  });
}

/**
 * The shared cases one `proof` pattern names, as paths under `fixtures/` without their extension.
 * `dir/*` is the case folders of `dir`, or its files when it holds no folder; `dir/*.yaml` is its
 * files of that extension; `file.json#*` is the named entries of a case file; anything else is one
 * whole folder or file. A name under `own/` is itself: no shared case stands behind it.
 * @param {string} fixtures
 * @param {string} pattern
 * @returns {string[]}
 */
export function expandProof(fixtures, pattern) {
  if (pattern.startsWith(OWN)) return /^own\/[a-z0-9-]+$/.test(pattern) ? [pattern] : [];
  const [path = "", entry] = pattern.split(ENTRY);
  if (entry !== undefined) {
    const file = join(fixtures, path);
    if (!existsSync(file)) return [];
    const wanted = globPattern(entry);
    return entryNames(file).filter((n) => wanted.test(n)).map((n) => `${withoutExtension(path)}${ENTRY}${n}`).sort();
  }
  if (!path.includes(WILDCARD)) return existsSync(join(fixtures, path)) ? [withoutExtension(path)] : [];

  const slash = path.lastIndexOf("/");
  const parent = path.slice(0, slash);
  const last = path.slice(slash + 1);
  if (parent.includes(WILDCARD)) throw new Error(`${pattern}: only the last part of a proof may hold "${WILDCARD}"`);
  const dir = join(fixtures, parent);
  if (!existsSync(dir)) return [];
  const children = readdirSync(dir, { withFileTypes: true }).filter((c) => !c.name.startsWith(".") && c.name !== "README.md");
  const namesFiles = /\.(json|ya?ml)$/.test(last);
  const folders = !namesFiles && children.some((c) => c.isDirectory());
  const wanted = globPattern(last);
  return children
    .filter((c) => c.isDirectory() === folders && wanted.test(folders || namesFiles ? c.name : withoutExtension(c.name)))
    .map((c) => `${parent}/${withoutExtension(c.name)}`)
    .sort();
}

/**
 * The pattern naming every sibling of the cases `pattern` names.
 * @param {string} fixtures
 * @param {string} pattern
 */
function family(fixtures, pattern) {
  if (pattern.startsWith(OWN)) return pattern;
  const [path = "", entry] = pattern.split(ENTRY);
  if (entry !== undefined) return `${path}${ENTRY}${WILDCARD}`;
  const parent = path.slice(0, Math.max(path.lastIndexOf("/"), 0));
  if (parent === "") return pattern; // a whole corpus as one case
  const extension = /\.(json|ya?ml)$/.exec(path)?.[0];
  if (extension === undefined) return `${parent}/${WILDCARD}`;
  // One named file stands for itself; a pattern over files stands for all files of that kind.
  return path.includes(WILDCARD) ? `${parent}/${WILDCARD}${extension}` : pattern;
}

/**
 * Cases that sit beside a named one and that no pattern names: a new case nobody has claimed. A
 * folder a pattern goes into is a corpus of its own, not a case.
 * @param {string} fixtures
 * @param {string[]} patterns every row's `proof`, together
 * @param {string[]} [exempt] folders that hold no feature's cases, each listed with a reason
 * @returns {string[]}
 */
export function unnamedCases(fixtures, patterns, exempt = []) {
  const named = new Set(patterns.flatMap((p) => expandProof(fixtures, p)));
  const families = new Set(patterns.map((p) => family(fixtures, p)));
  const all = new Set([...families].flatMap((f) => expandProof(fixtures, f)));
  return [...all]
    .filter((c) => !named.has(c) && !exempt.includes(c) && !patterns.some((p) => p.startsWith(`${c}/`))).sort();
}

/**
 * Shared test folders no pattern names: each top-level corpus, or each `scenarios` folder in it.
 * @param {string} fixtures
 * @param {string[]} patterns every row's `proof`, together
 * @param {string[]} exempt corpora that hold no feature's cases, each listed with a reason
 * @returns {string[]}
 */
export function unnamedFolders(fixtures, patterns, exempt) {
  const paths = patterns.map((p) => p.split(ENTRY)[0] ?? p);
  /** @param {string} folder */
  const named = (folder) => paths.some((p) => p === folder || p.startsWith(`${folder}/`));
  /** @param {string} rel @returns {string[]} */
  const nested = (rel) => readdirSync(join(fixtures, rel), { withFileTypes: true }).filter((c) => c.isDirectory())
    .flatMap((c) => c.name === SCENARIOS ? [`${rel}/${SCENARIOS}`] : nested(`${rel}/${c.name}`));
  return readdirSync(fixtures, { withFileTypes: true })
    .filter((c) => c.isDirectory() && !exempt.includes(c.name))
    .flatMap((c) => { const inner = nested(c.name); return inner.length > 0 ? inner : [c.name]; })
    .filter((folder) => !named(folder) && !exempt.includes(folder)).sort();
}

/**
 * What is wrong with a gap as written, before any test result is looked at.
 * @param {string} id
 * @param {string} language
 * @param {Partial<Gap>} gap
 * @returns {string[]}
 */
export function gapProblems(id, language, gap) {
  if (gap.state === WORKS) return [`${id}: "${WORKS}" cannot be written for ${language}. Only a test run gives that answer.`];
  if (gap.through !== undefined) {
    if (language !== THROUGH.from || gap.through !== THROUGH.to) {
      return [`${id}: only ${THROUGH.from} may answer through ${THROUGH.to}, not ${language} through ${gap.through}`];
    }
    if (gap.state === undefined) return [];
    if (gap.cases === undefined) return [`${id}: ${language} answers through ${gap.through} and has a state too, so it must name the cases it takes`];
  } else if (gap.cases !== undefined) {
    return [`${id}: only a gap that answers through ${THROUGH.to} may list cases (${language})`];
  }
  /** @type {string[]} */
  const problems = [];
  if (gap.state === undefined || !GAP_STATES.includes(gap.state)) {
    problems.push(`${id}: ${language} has a gap with the unknown state "${gap.state}" (expected ${GAP_STATES.join(", ")})`);
  }
  if (typeof gap.why !== "string" || gap.why.trim() === "") problems.push(`${id}: ${language} has a gap with no reason`);
  const lists = Array.isArray(gap.without) && gap.without.length > 0;
  if (gap.state === PARTLY && !lists) problems.push(`${id}: ${language} is listed as ${PARTLY} and must name the unproved cases under without`);
  if (gap.tells !== undefined && gap.quiet !== undefined) problems.push(`${id}: ${language} has a gap with both tells and quiet`);
  if (gap.tells !== undefined && !TOLD_STATES.includes(gap.state ?? "")) problems.push(`${id}: ${language} has a gap with tells, and "${gap.state}" is not told to a user`);
  if (gap.state !== PARTLY && gap.without !== undefined) problems.push(`${id}: only a ${PARTLY} gap may list cases under without (${language})`);
  return problems;
}

/**
 * One feature's answer in one language that ran. A language in `ungenerated` needs a gap even when every case passed: those cases reach it some other way, such as
 * the loader accepting the words.
 * @param {{ id: string, language: string, cases: string[], passed: ReadonlySet<string>, gap?: Gap | undefined, ungenerated?: boolean }} input
 * @returns {Answer}
 */
export function answerFor({ id, language, cases, passed, gap, ungenerated = false }) {
  const notRun = cases.filter((c) => !passed.has(c));
  const count = `${cases.length - notRun.length} of ${cases.length} shared cases passed in ${language}`;
  if (ungenerated && gap?.state !== PARTLY) {
    if (gap === undefined) return { problem: `${id}: no answer for ${language}. It has no generator for the feature, or does not know its words. Write why not under gaps.` };
    return { state: gap.state ?? "" };
  }
  if (gap === undefined) {
    if (notRun.length === 0) return { state: WORKS };
    return { problem: `${id}: no answer for ${language}. ${count}, first not run: ${notRun[0]}. Run them, or write why not under gaps.` };
  }
  if (notRun.length === 0) return { problem: `${id}: ${language} is listed as ${gap.state}, but ${count}. Remove the gap.` };
  if (gap.state === PARTLY) {
    if (notRun.length === cases.length) {
      return { problem: `${id}: ${language} is listed as ${PARTLY}, but no shared case passed in ${language}. List it as missing, refused or untested.` };
    }
    const listed = new Set(gap.without ?? []);
    if (listed.size === notRun.length && notRun.every((c) => listed.has(c))) return { state: PARTLY };
    return { problem: `${id}: ${language} is listed as ${PARTLY}, but the cases that did not run are not the ones listed: ${notRun.join(", ")}` };
  }
  if (notRun.length < cases.length) {
    return { problem: `${id}: ${language} is listed as ${gap.state}, but ${count}. List it as ${PARTLY}, naming the cases that did not run.` };
  }
  return { state: gap.state ?? "" };
}

/**
 * Every row's answer in every language that ran. The row of a pack has none.
 * @param {Row[]} rows
 * @param {ReadonlyMap<string, ReadonlySet<string>>} passed
 * @param {readonly string[]} ran the languages whose tests this run was meant to run
 */
export function joinAnswers(rows, passed, ran) {
  /** @type {ReadonlySet<string>} */
  const none = new Set();
  const problems = ran.filter((l) => (passed.get(l)?.size ?? 0) === 0).map((l) => `${l}: its tests ran, but left no proof lines`);
  /** @type {Map<string, Record<string, string>>} */
  const answers = new Map();
  for (const { id, cases, gaps, ungenerated = [], asks = [] } of rows) {
    problems.push(...asks.filter((l) => ran.includes(l) && !passed.get(l)?.has(`${ASKS}${id}`)).map((l) =>
      `${id}: ${l} has a message for this feature, and no test asked its tool for it. The answer must name the feature, the language and the page.`));
    if (cases.length === 0) continue;
    /** @type {Record<string, string>} */
    const states = {};
    /** @param {string} language @param {Gap} [gap] @param {string[]} [borrowed] */
    const judge = (language, gap, borrowed = []) => answerFor({
      id, language, cases, passed: new Set([...(passed.get(language) ?? none), ...borrowed]), gap, ungenerated: ungenerated.includes(language),
    });
    for (const language of ran) {
      const gap = gaps[language];
      const source = gap?.through;
      if (source !== undefined && gap?.cases === undefined && !ungenerated.includes(language)) {
        const base = judge(source, gaps[source]);
        if (base.problem === undefined) states[language] = base.state;
        else problems.push(`${id}: ${language} answers through ${source}, which has no right answer itself.`);
        continue;
      }
      const own = gap?.state === undefined ? undefined : gap;
      const borrowed = source === undefined ? [] : (gap?.cases ?? []).filter((c) => passed.get(source)?.has(c));
      const answer = judge(language, own, borrowed);
      if (answer.problem !== undefined) problems.push(answer.problem);
      else states[language] = answer.state;
    }
    answers.set(id, states);
  }
  return { answers, problems };
}

/**
 * A row that says neither what proves it nor which pack it is.
 * @param {Row[]} rows
 * @returns {string[]}
 */
export function unprovedRows(rows) {
  return rows.filter((r) => r.cases.length === 0 && r.pack === undefined).map((r) =>
    `${r.id}: no language has an answer, because the row names no test case. ` +
    `Name the cases under proof in agent-context/shared/capabilities.yaml, and write under gaps each language that does not pass them.`);
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function proofFiles(dir) {
  if (!existsSync(dir)) return [];
  if (statSync(dir).isFile()) return dir.endsWith(PROOF_FILE) ? [dir] : [];
  return readdirSync(dir).sort().flatMap((name) => proofFiles(join(dir, name)));
}

/**
 * Every proof line under `dir`, one folder per CI job. A line that names no known case or language
 * is a problem: a misspelled case would otherwise read as one that never ran.
 * @param {string} dir
 * @param {ReadonlySet<string>} known
 * @param {readonly string[]} [exempt] folders that hold no feature's cases; their lines are ignored
 * @returns {{ passed: Map<string, Set<string>>, problems: string[] }}
 */
export function readProofLines(dir, known, exempt = []) {
  /** @type {Map<string, Set<string>>} */
  const passed = new Map();
  /** @type {string[]} */
  const problems = [];
  for (const file of proofFiles(dir)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line === "") continue;
      const [language = "", name, ...rest] = line.split("\t");
      if (name === undefined || rest.length > 0 || !LANGUAGES.includes(language)) {
        problems.push(`${basename(file)}: not a proof line: ${JSON.stringify(line)}`);
      } else if (exempt.some((f) => name === f || name.startsWith(`${f}/`))) {
        continue;
      } else if (!known.has(name)) {
        problems.push(`${basename(file)}: ${language} proved "${name}", which no row of the list names`);
      } else {
        const cases = passed.get(language) ?? new Set();
        cases.add(name);
        passed.set(language, cases);
      }
    }
  }
  return { passed, problems };
}

/**
 * Join the list of the repository at `root` with the proof lines under `proof`.
 * @param {string} root
 * @param {string} proof
 * @param {readonly string[]} ran
 */
export function answersAt(root, proof, ran) {
  /** @type {{ noFeature: string[], rows: Row[] }} */
  const { noFeature, rows } = JSON.parse(readFileSync(join(root, PORT_ANSWERS_FILE), "utf8"));
  const known = rows.flatMap((r) => [...r.cases, ...(r.asks === undefined ? [] : [`${ASKS}${r.id}`])]);
  const lines = readProofLines(proof, new Set(known), noFeature);
  const joined = joinAnswers(rows, lines.passed, ran);
  return { ...joined, problems: [...lines.problems, ...unprovedRows(rows), ...joined.problems] };
}

// ── CLI ───────────────────────────────────────────────────────────────────────
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  /** @param {string} name */
  const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
  const root = resolve(option("--root") ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const proof = option("--proof");
  const ports = option("--ports")?.split(" ").filter(Boolean);
  const unknown = ports?.filter((p) => !Object.hasOwn(PORT_LANGUAGES, p)) ?? [];
  if (proof === undefined || ports === undefined || unknown.length > 0) {
    console.error(`usage: node scripts/port-answers.mjs --proof <dir> --ports "${Object.keys(PORT_LANGUAGES).join(" ")}"` +
      (unknown.length > 0 ? `   (unknown: ${unknown.join(", ")})` : ""));
    process.exit(2);
  }
  const ran = Object.entries(PORT_LANGUAGES).flatMap(([port, languages]) => ports.includes(port) ? languages : []);
  const { answers, problems } = answersAt(root, proof, ran);
  for (const p of problems) console.error(`✗ ${p}`);
  for (const language of ran) {
    const states = [...answers.values()].map((a) => a[language]);
    const counts = [WORKS, ...GAP_STATES].map((s) => [states.filter((a) => a === s).length, s]).filter(([n]) => n !== 0);
    console.log(`${language}: ${counts.map(([n, s]) => `${n} ${s}`).join(", ") || "no answer"}`);
  }
  if (problems.length > 0) process.exit(1);
  console.log(ran.length === 0 ? "no language ran, so there is nothing to compare" : "every language that ran has an answer for every feature");
}
