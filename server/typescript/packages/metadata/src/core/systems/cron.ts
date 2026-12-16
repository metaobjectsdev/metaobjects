// `app.job @schedule`, a five-field cron expression in UTC, read into the values each field
// matches. Every platform pack writes its own scheduler's form from this one reading, and the
// core rule `ERR_SCHEDULE_BREAKS_PROMISE` (systems-rules.ts) judges a job's schedule with it.
// It moved here from the delivery pack, which re-exports it unchanged.
//
// What cron implementations disagree on is refused, not guessed: a day field that starts with `*`
// but is not `*` beside a restricted other day field (`0 0 */2 * 1`), a range that wraps
// (`22-2`), and a step on a single value (`5/15`).

interface Field {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly names?: readonly string[];
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

const FIELDS: readonly Field[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS },
  { name: "day of week", min: 0, max: 7, names: WEEKDAYS },
];

/** Each field's matching values, sorted; undefined for `*`, every value. A job runs when EITHER day field matches if both are restricted. */
export interface Cron {
  readonly minute?: readonly number[];
  readonly hour?: readonly number[];
  readonly day?: readonly number[];
  readonly month?: readonly number[];
  /** 1 (Monday) to 7 (Sunday). */
  readonly weekday?: readonly number[];
}

class NotCron extends Error {}

function value(text: string, f: Field): number {
  const named = f.names?.indexOf(text.toLowerCase()) ?? -1;
  if (named >= 0) return named + f.min;
  if (!/^\d+$/.test(text)) throw new NotCron(`"${text}" is not a ${f.name}`);
  const n = Number(text);
  if (n < f.min || n > f.max) throw new NotCron(`${f.name} ${n} is outside ${f.min} to ${f.max}`);
  return n;
}

/** The values one field matches, sorted, Sunday as 7; undefined for `*`, every value. */
function matches(text: string, f: Field): number[] | undefined {
  if (text === "*") return undefined;
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^([^/-]+)(?:-([^/-]+))?(?:\/(\d+))?$/.exec(part);
    if (m === null) throw new NotCron(`"${part}" is not a ${f.name}`);
    const [, from, to, step] = m;
    if (step !== undefined && Number(step) === 0) throw new NotCron(`"${part}" steps by 0`);
    if (from === "*" && to !== undefined) throw new NotCron(`"${part}" is not a ${f.name}`);
    if (step !== undefined && from !== "*" && to === undefined) {
      throw new NotCron(`cron implementations read "${part}", a step on a single value, differently: write the range (${from}-${f.max}/${step})`);
    }
    // Day of week counts to 7 so that a range may end on Sunday (5-7); `*` stops at Saturday.
    const last = f.max === 7 ? 6 : f.max;
    const lo = from === "*" ? f.min : value(from!, f);
    const hi = from === "*" ? last : to === undefined ? lo : value(to, f);
    if (hi < lo) throw new NotCron(`"${part}" ends before it starts`);
    for (let v = lo; v <= hi; v += step === undefined ? 1 : Number(step)) out.add(f.max === 7 ? v % 7 || 7 : v);
  }
  return [...out].sort((a, b) => a - b);
}

/** A cron expression's five fields, or why it has no one meaning. */
export function readCron(text: string): Cron | { readonly why: string } {
  const fields = text.trim().split(/\s+/);
  if (fields.length !== FIELDS.length) return { why: `it has ${fields.length} field${fields.length === 1 ? "" : "s"}, and a schedule is a five-field cron expression` };
  try {
    const [minute, hour, day, month, weekday] = FIELDS.map((f, i) => matches(fields[i]!, f));
    if (day !== undefined && weekday !== undefined && (fields[2]!.startsWith("*") || fields[4]!.startsWith("*"))) {
      return { why: `cron implementations disagree on whether "${fields[2]}" and "${fields[4]}" must both match or either may: list the days instead of stepping over "*"` };
    }
    return {
      ...(minute !== undefined ? { minute } : {}),
      ...(hour !== undefined ? { hour } : {}),
      ...(day !== undefined ? { day } : {}),
      ...(month !== undefined ? { month } : {}),
      ...(weekday !== undefined ? { weekday } : {}),
    };
  } catch (e) {
    if (e instanceof NotCron) return { why: e.message };
    throw e;
  }
}
