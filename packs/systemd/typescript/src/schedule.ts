// `app.job @schedule` (a five-field cron expression in UTC) as systemd `OnCalendar=` values that
// elapse at exactly the same minutes. Each field is read into the set of values it matches and
// written back as that set, so nothing depends on how the two notations spell a step.
//
// Cron runs a job when EITHER day field matches if both are restricted; systemd's one expression
// means both. Two `OnCalendar=` lines are a union, so that case becomes one line per day field.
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

export type Calendar = { readonly onCalendar: readonly string[] } | { readonly why: string };

class NoExactForm extends Error {}

function value(text: string, f: Field): number {
  const named = f.names?.indexOf(text.toLowerCase()) ?? -1;
  if (named >= 0) return named + f.min;
  if (!/^\d+$/.test(text)) throw new NoExactForm(`"${text}" is not a ${f.name}`);
  const n = Number(text);
  if (n < f.min || n > f.max) throw new NoExactForm(`${f.name} ${n} is outside ${f.min} to ${f.max}`);
  return n;
}

/** The values one field matches, sorted, Sunday as 7 (systemd's week starts on Monday); undefined for `*`, every value. */
function matches(text: string, f: Field): number[] | undefined {
  if (text === "*") return undefined;
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^([^/-]+)(?:-([^/-]+))?(?:\/(\d+))?$/.exec(part);
    if (m === null) throw new NoExactForm(`"${part}" is not a ${f.name}`);
    const [, from, to, step] = m;
    if (step !== undefined && Number(step) === 0) throw new NoExactForm(`"${part}" steps by 0`);
    if (from === "*" && to !== undefined) throw new NoExactForm(`"${part}" is not a ${f.name}`);
    if (step !== undefined && from !== "*" && to === undefined) {
      throw new NoExactForm(`cron implementations read "${part}", a step on a single value, differently: write the range (${from}-${f.max}/${step})`);
    }
    // Day of week counts to 7 so that a range may end on Sunday (5-7); `*` stops at Saturday.
    const last = f.max === 7 ? 6 : f.max;
    const lo = from === "*" ? f.min : value(from!, f);
    const hi = from === "*" ? last : to === undefined ? lo : value(to, f);
    if (hi < lo) throw new NoExactForm(`"${part}" ends before it starts`);
    for (let v = lo; v <= hi; v += step === undefined ? 1 : Number(step)) out.add(f.max === 7 ? v % 7 || 7 : v);
  }
  return [...out].sort((a, b) => a - b);
}

/** A sorted set as systemd writes one: runs of three or more as `a..b`, the rest listed. */
function written(values: readonly number[] | undefined, as: (v: number) => string): string {
  if (values === undefined) return "*";
  const parts: string[] = [];
  for (let i = 0; i < values.length; ) {
    let j = i;
    while (j + 1 < values.length && values[j + 1] === values[j]! + 1) j++;
    if (j - i >= 2) parts.push(`${as(values[i]!)}..${as(values[j]!)}`);
    else for (let k = i; k <= j; k++) parts.push(as(values[k]!));
    i = j + 1;
  }
  return parts.join(",");
}

const two = (v: number): string => String(v).padStart(2, "0");
const weekday = (v: number): string => WEEKDAYS[v % 7]!.charAt(0).toUpperCase() + WEEKDAYS[v % 7]!.slice(1);

/** The `OnCalendar=` values that elapse exactly when `cron` runs, in UTC, or why there are none. */
export function onCalendar(cron: string): Calendar {
  const text = cron.trim().split(/\s+/);
  if (text.length !== FIELDS.length) return { why: `it has ${text.length} field${text.length === 1 ? "" : "s"}, and a schedule is a five-field cron expression` };
  try {
    const [minute, hour, day, month, dow] = FIELDS.map((f, i) => matches(text[i]!, f));
    const time = `${written(hour, two)}:${written(minute, two)}:00 UTC`;
    const date = (d: readonly number[] | undefined): string => `*-${written(month, two)}-${written(d, two)}`;
    const days = dow === undefined ? "" : `${written(dow, weekday)} `;
    if (day === undefined || dow === undefined) return { onCalendar: [`${days}${date(day)} ${time}`] };
    if (text[2]!.startsWith("*") || text[4]!.startsWith("*")) {
      return { why: `cron implementations disagree on whether "${text[2]}" and "${text[4]}" must both match or either may: list the days instead of stepping over "*"` };
    }
    return { onCalendar: [`${date(day)} ${time}`, `${days}${date(undefined)} ${time}`] };
  } catch (e) {
    if (e instanceof NoExactForm) return { why: e.message };
    throw e;
  }
}
