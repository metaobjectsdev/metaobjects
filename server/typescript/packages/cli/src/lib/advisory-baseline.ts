// The advisory baseline and the declined-finding list: how a review sees only what is NEW.
//
// A project that adopts the advisories late has a backlog, and a review that re-reports the
// backlog on every pull request teaches its readers to skip the section (one estate declined
// the same advisory in nine reviews while its count grew from 20 to 50). Two mechanisms fix
// that, and both are committed files a reviewer can read:
//
//   .metaobjects/advisory-baseline.json   the findings the project had when it was written.
//       `meta verify --new-only` reports only findings beyond it. Written by
//       `meta verify --write-advisory-baseline`, in a stable order, and never rewritten when
//       nothing changed. A finding's identity is its rule, file and construct, never its line,
//       so moving code does not make an old finding new.
//
//   verify.antiPatternIgnore in metaobjects.config.ts   a declined finding is ONE entry with a
//       reason: `{ rule: "unconsumed-generator", construct: "grid", reason: "the admin UI lands
//       next sprint" }`. An entry without a reason is refused by name and declines nothing: a
//       decline is a decision, and the reason is the record of it.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { globToRegExp } from "./anti-patterns.js";
import type { AdvisoryIgnoreEntry } from "@metaobjectsdev/codegen-ts";
import type { AdvisoryFindingRow } from "./advisory.js";

/** Where the baseline lives, relative to the project root. */
export const ADVISORY_BASELINE_FILE = join(".metaobjects", "advisory-baseline.json");

const BASELINE_VERSION = 1;

/** One baselined finding kind: how many findings share this identity. */
export interface BaselineEntry {
  rule: string;
  file: string;
  construct: string;
  count: number;
}

const keyOf = (r: { rule: string; file: string; construct: string }): string => `${r.rule}\u0000${r.file}\u0000${r.construct}`;

/** The baseline a set of rows makes, sorted, one entry per identity. */
export function baselineOf(rows: readonly AdvisoryFindingRow[]): BaselineEntry[] {
  const counts = new Map<string, BaselineEntry>();
  for (const r of rows) {
    const k = keyOf(r);
    const e = counts.get(k);
    if (e === undefined) counts.set(k, { rule: r.rule, file: r.file, construct: r.construct, count: 1 });
    else e.count++;
  }
  return [...counts.values()].sort(
    (a, b) => cmp(a.rule, b.rule) || cmp(a.file, b.file) || cmp(a.construct, b.construct),
  );
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The baseline file's text for a set of rows. Stable: the same findings give the same bytes. */
export function renderBaseline(rows: readonly AdvisoryFindingRow[]): string {
  return (
    JSON.stringify(
      {
        version: BASELINE_VERSION,
        note:
          "Advisory findings this project had when the file was written. `meta verify --new-only` " +
          "reports only findings beyond these. Rewrite with `meta verify --write-advisory-baseline`.",
        findings: baselineOf(rows),
      },
      null,
      2,
    ) + "\n"
  );
}

/**
 * Write the baseline unless the file already holds these exact bytes. Returns whether it wrote.
 */
export function writeAdvisoryBaseline(projectRoot: string, rows: readonly AdvisoryFindingRow[]): boolean {
  const path = join(projectRoot, ADVISORY_BASELINE_FILE);
  const next = renderBaseline(rows);
  let current: string | undefined;
  try {
    current = readFileSync(path, "utf8");
  } catch {
    current = undefined;
  }
  if (current === next) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, next, "utf8");
  return true;
}

/** The committed baseline, or undefined when there is none or it does not parse. */
export function readAdvisoryBaseline(projectRoot: string): BaselineEntry[] | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(projectRoot, ADVISORY_BASELINE_FILE), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || !Array.isArray((raw as { findings?: unknown }).findings)) return undefined;
  const out: BaselineEntry[] = [];
  for (const e of (raw as { findings: unknown[] }).findings) {
    if (typeof e !== "object" || e === null) continue;
    const { rule, file, construct, count } = e as Record<string, unknown>;
    if (typeof rule === "string" && typeof file === "string" && typeof construct === "string" && typeof count === "number") {
      out.push({ rule, file, construct, count });
    }
  }
  return out;
}

/**
 * The rows beyond the baseline. When an identity has more findings than the baseline counted,
 * the LAST ones (by order in `rows`, which is file then line) are the new ones.
 */
export function rowsBeyondBaseline<R extends AdvisoryFindingRow>(
  rows: readonly R[],
  baseline: readonly BaselineEntry[],
): { fresh: R[]; known: number } {
  const total = new Map<string, number>();
  for (const r of rows) total.set(keyOf(r), (total.get(keyOf(r)) ?? 0) + 1);
  const allowed = new Map(baseline.map((b) => [keyOf(b), b.count]));
  const seen = new Map<string, number>();
  const fresh: R[] = [];
  let known = 0;
  for (const r of rows) {
    const k = keyOf(r);
    const i = (seen.get(k) ?? 0) + 1;
    seen.set(k, i);
    // The first `allowed` findings of an identity are the baselined ones; any after are new.
    if (i <= Math.min(allowed.get(k) ?? 0, total.get(k) ?? 0)) known++;
    else fresh.push(r);
  }
  return { fresh, known };
}

// ---------------------------------------------------------------------------
// declined findings: `verify.antiPatternIgnore` object entries
// ---------------------------------------------------------------------------

/** A parsed ignore list: the path globs that prune the scan, and the declines that filter rows. */
export interface ParsedIgnore {
  /** Plain string entries: globs the source scans never read. */
  globs: string[];
  declines: { entry: AdvisoryIgnoreEntry; path?: RegExp }[];
  /** One line per entry that was refused, naming it and why. */
  refused: string[];
}

/** Split `verify.antiPatternIgnore` into scan globs and reasoned declines. */
export function parseAdvisoryIgnore(list: readonly unknown[] | undefined): ParsedIgnore {
  const out: ParsedIgnore = { globs: [], declines: [], refused: [] };
  for (const [i, e] of (list ?? []).entries()) {
    if (typeof e === "string") {
      out.globs.push(e);
      continue;
    }
    if (typeof e !== "object" || e === null) {
      out.refused.push(`verify.antiPatternIgnore[${i}] is neither a path glob nor an entry object; it declines nothing.`);
      continue;
    }
    const { path, rule, construct, reason } = e as Record<string, unknown>;
    const shown = JSON.stringify(e);
    if (typeof reason !== "string" || reason.trim().length === 0) {
      out.refused.push(
        `verify.antiPatternIgnore[${i}] ${shown} has no reason, so it declines nothing. A declined ` +
          `finding needs one line saying why: { ..., reason: "<why this is right here>" }.`,
      );
      continue;
    }
    if (path === undefined && rule === undefined && construct === undefined) {
      out.refused.push(`verify.antiPatternIgnore[${i}] ${shown} names no path, rule or construct, so it would decline everything; it declines nothing.`);
      continue;
    }
    if ((path !== undefined && typeof path !== "string") || (rule !== undefined && typeof rule !== "string") || (construct !== undefined && typeof construct !== "string")) {
      out.refused.push(`verify.antiPatternIgnore[${i}] ${shown}: path, rule and construct must be strings; it declines nothing.`);
      continue;
    }
    const entry: AdvisoryIgnoreEntry = {
      reason,
      ...(path !== undefined && { path }),
      ...(rule !== undefined && { rule }),
      ...(construct !== undefined && { construct }),
    };
    out.declines.push({ entry, ...(path !== undefined && { path: globToRegExp(path) }) });
  }
  return out;
}

/** Does a decline match a row? Every field it names must match. */
function declines(d: ParsedIgnore["declines"][number], row: AdvisoryFindingRow): boolean {
  if (d.entry.rule !== undefined && d.entry.rule !== row.rule) return false;
  if (d.entry.construct !== undefined && d.entry.construct !== row.construct) return false;
  if (d.path !== undefined && !d.path.test(row.file)) return false;
  return true;
}

/** The rows no reasoned decline matches, and how many were declined. */
export function applyDeclines<R extends AdvisoryFindingRow>(rows: readonly R[], parsed: ParsedIgnore): { kept: R[]; declined: number } {
  if (parsed.declines.length === 0) return { kept: [...rows], declined: 0 };
  const kept = rows.filter((r) => !parsed.declines.some((d) => declines(d, r)));
  return { kept, declined: rows.length - kept.length };
}
