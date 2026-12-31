#!/usr/bin/env node
// Every language has an answer for every feature (ADR-0077).
//
// The capability list (agent-context/shared/capabilities.yaml) names, per feature, the shared test
// cases that prove it (`proof`) and, per language, why a case is not proved (`gaps`). A test runner
// writes one line per case it passed. This module joins the two: a language's answer comes from its
// own test run, and the word "works" can never be typed.
//
// Node builtins only: the final pull-request job runs it on a bare checkout.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

/** Every language the project ships, in the order its tables use. */
export const LANGUAGES = Object.freeze(["typescript", "csharp", "java", "kotlin", "python", "rust"]);

/** The answer only a test run gives. */
export const WORKS = "works";
const PARTLY = "partly";
/** The answers a person may write, each with a reason. */
export const GAP_STATES = Object.freeze([PARTLY, "refused", "missing", "untested"]);

/** Kotlin runs on Java's loader and Maven plugin, so there, and nowhere else, one run answers for two. */
const THROUGH = Object.freeze({ from: "kotlin", to: "java" });

/** The folder name that marks a nested corpus. */
const SCENARIOS = "scenarios";

/** Separates a case file from the named entry inside it. */
const ENTRY = "#";
const WILDCARD = "*";
const PROOF_FILE = ".tsv";

/**
 * @typedef {{ state?: string, why?: string, instead?: string, without?: string[], through?: string }} Gap
 * @typedef {{ id: string, capability: string, cases: string[], gaps: Record<string, Gap> }} Row
 * @typedef {{ state: string, problem?: undefined } | { problem: string, state?: undefined }} Answer
 */

/** @param {string} path */
const withoutExtension = (path) => path.replace(/\.(json|ya?ml)$/, "");

/** @param {string} glob */
const globPattern = (glob) =>
  new RegExp(`^${glob.split(WILDCARD).map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

/**
 * The names of a JSON case file's entries.
 * @param {string} file
 * @returns {string[]}
 */
function entryNames(file) {
  const body = JSON.parse(readFileSync(file, "utf8"));
  const cases = Array.isArray(body) ? body : body.cases;
  if (!Array.isArray(cases)) throw new Error(`${file}: no list of cases`);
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
 * whole folder or file.
 * @param {string} fixtures
 * @param {string} pattern
 * @returns {string[]}
 */
export function expandProof(fixtures, pattern) {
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
 * Cases that sit beside a named one and that no pattern names: a new case nobody has claimed.
 * @param {string} fixtures
 * @param {string[]} patterns every row's `proof`, together
 * @returns {string[]}
 */
export function unnamedCases(fixtures, patterns) {
  const named = new Set(patterns.flatMap((p) => expandProof(fixtures, p)));
  const families = new Set(patterns.map((p) => family(fixtures, p)));
  const all = new Set([...families].flatMap((f) => expandProof(fixtures, f)));
  return [...all].filter((c) => !named.has(c)).sort();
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
    .filter((folder) => !named(folder)).sort();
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
    if (language === THROUGH.from && gap.through === THROUGH.to) return [];
    return [`${id}: only ${THROUGH.from} may answer through ${THROUGH.to}, not ${language} through ${gap.through}`];
  }
  /** @type {string[]} */
  const problems = [];
  if (gap.state === undefined || !GAP_STATES.includes(gap.state)) {
    problems.push(`${id}: ${language} has a gap with the unknown state "${gap.state}" (expected ${GAP_STATES.join(", ")})`);
  }
  if (typeof gap.why !== "string" || gap.why.trim() === "") problems.push(`${id}: ${language} has a gap with no reason`);
  const lists = Array.isArray(gap.without) && gap.without.length > 0;
  if (gap.state === PARTLY && !lists) problems.push(`${id}: ${language} is listed as ${PARTLY} and must name the unproved cases under without`);
  if (gap.state !== PARTLY && gap.without !== undefined) problems.push(`${id}: only a ${PARTLY} gap may list cases under without (${language})`);
  return problems;
}

/**
 * One feature's answer in one language that ran.
 * @param {{ id: string, language: string, cases: string[], passed: ReadonlySet<string>, gap?: Gap | undefined }} input
 * @returns {Answer}
 */
export function answerFor({ id, language, cases, passed, gap }) {
  const notRun = cases.filter((c) => !passed.has(c));
  const count = `${cases.length - notRun.length} of ${cases.length} shared cases passed in ${language}`;
  if (gap === undefined) {
    if (notRun.length === 0) return { state: WORKS };
    return { problem: `${id}: no answer for ${language}. ${count}, first not run: ${notRun[0]}. Run them, or write why not under gaps.` };
  }
  if (notRun.length === 0) return { problem: `${id}: ${language} is listed as ${gap.state}, but ${count}. Remove the gap.` };
  if (gap.state === PARTLY) {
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
 * Every row's answer in every language that ran. `unjoined` rows name no shared case yet.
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
  /** @type {string[]} */
  const unjoined = [];
  for (const { id, cases, gaps } of rows) {
    if (cases.length === 0) { unjoined.push(id); continue; }
    /** @type {Record<string, string>} */
    const states = {};
    for (const language of ran) {
      const gap = gaps[language];
      if (gap?.through !== undefined) {
        const base = passed.get(gap.through) ?? none;
        if (cases.every((c) => base.has(c))) states[language] = WORKS;
        else problems.push(`${id}: ${language} answers through ${gap.through}, whose own proof is not complete.`);
        continue;
      }
      const answer = answerFor({ id, language, cases, passed: passed.get(language) ?? none, gap });
      if (answer.problem !== undefined) problems.push(answer.problem);
      else states[language] = answer.state;
    }
    answers.set(id, states);
  }
  return { answers, problems, unjoined };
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
 * @returns {{ passed: Map<string, Set<string>>, problems: string[] }}
 */
export function readProofLines(dir, known) {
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
