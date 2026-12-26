// `app.job @schedule` as Railway's `deploy.cronSchedule` (docs.railway.com/cron-jobs): a
// five-field cron expression in UTC, its runs at least five minutes apart. The delivery pack
// reads the expression; this file refuses one Railway would not keep, and writes the values
// Railway's page shows (numbers, Sunday as 0) where the model names a day or a month.
import { readCron, type Cron } from "@metaobjectsdev/pack-delivery";
import { MIN_CRON_MINUTES } from "./constants.js";

const HOUR = 60;
const DAY = 24 * HOUR;
const DAY_MS = 86_400_000;
/** The Gregorian calendar repeats its weekdays and leap days after 28 years, this century. */
const CALENDAR_DAYS = 28 * 365 + 7;

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

/** The minutes of a day `c` runs at, sorted. */
function times(c: Cron): number[] {
  return (c.hour ?? range(24)).flatMap((h) => (c.minute ?? range(HOUR)).map((m) => h * HOUR + m));
}

function runsOn(c: Cron, at: Date): boolean {
  if (c.month !== undefined && !c.month.includes(at.getUTCMonth() + 1)) return false;
  const day = c.day?.includes(at.getUTCDate());
  const weekday = c.weekday?.includes(at.getUTCDay() || 7);
  if (day === undefined && weekday === undefined) return true;
  return day === true || weekday === true;
}

/** The fewest minutes between two runs of `c`. */
function closest(c: Cron): number {
  const at = times(c);
  let least = Infinity;
  for (let i = 1; i < at.length; i++) least = Math.min(least, at[i]! - at[i - 1]!);
  const overnight = at[0]! + DAY - at[at.length - 1]!;
  if (overnight >= least) return least;
  const start = Date.UTC(2024, 0, 1);
  let before = runsOn(c, new Date(start));
  for (let d = 1; d <= CALENDAR_DAYS; d++) {
    const now = runsOn(c, new Date(start + d * DAY_MS));
    if (before && now) return overnight;
    before = now;
  }
  return least;
}

/** A Railway volume's own backup schedules, and how many days each keeps a backup (docs.railway.com/volumes/backups). */
export type VolumeBackup = { readonly name: "Daily" | "Weekly" | "Monthly"; readonly days: number };

/** The backup schedule of Railway's that runs as often as `schedule`: once a day, a week or a month. Undefined: none does. */
export function volumeBackup(schedule: string): VolumeBackup | undefined {
  const c = readCron(schedule);
  if ("why" in c || c.minute?.length !== 1 || c.hour?.length !== 1 || c.month !== undefined) return undefined;
  if (c.day === undefined && c.weekday === undefined) return { name: "Daily", days: 6 };
  if (c.day === undefined && c.weekday?.length === 1) return { name: "Weekly", days: 27 };
  if (c.weekday === undefined && c.day?.length === 1) return { name: "Monthly", days: 89 };
  return undefined;
}

/** The `cronSchedule` that runs when `schedule` says, or why Railway cannot keep it. */
export function cronSchedule(schedule: string): { readonly cron: string } | { readonly why: string } {
  const c = readCron(schedule);
  if ("why" in c) return c;
  const gap = closest(c);
  if (gap < MIN_CRON_MINUTES) {
    return { why: `two of its runs are ${gap} minute${gap === 1 ? "" : "s"} apart, and Railway starts scheduled runs at least ${MIN_CRON_MINUTES} minutes apart` };
  }
  const fields = schedule.trim().split(/\s+/);
  if (/[a-z]/i.test(fields[3]!)) fields[3] = c.month!.join(",");
  if (/[a-z7]/i.test(fields[4]!)) fields[4] = c.weekday!.map((d) => d % 7).sort((a, b) => a - b).join(",");
  return { cron: fields.join(" ") };
}
