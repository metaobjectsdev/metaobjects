// `app.job @schedule` (a five-field cron expression in the zone of `@timeZone`, UTC when absent,
// read by the delivery pack) as systemd `OnCalendar=` values that elapse at exactly the same
// minutes. Each field is written back as the set of values it matches, so nothing depends on how
// the two notations spell a step.
//
// Cron runs a job when EITHER day field matches if both are restricted; systemd's one expression
// means both. Two `OnCalendar=` lines are a union, so that case becomes one line per day field.
import { readCron } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_TIME_ZONE } from "./constants.js";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export type Calendar = { readonly onCalendar: readonly string[] } | { readonly why: string };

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
const weekday = (v: number): string => WEEKDAYS[v % 7]!;

/** The `OnCalendar=` values that elapse exactly when `cron` runs, in `zone` (UTC by default), or why there are none. */
export function onCalendar(cron: string, zone = DEFAULT_TIME_ZONE): Calendar {
  const read = readCron(cron);
  if ("why" in read) return read;
  const { minute, hour, day, month, weekday: dow } = read;
  const time = `${written(hour, two)}:${written(minute, two)}:00 ${zone}`;
  const date = (d: readonly number[] | undefined): string => `*-${written(month, two)}-${written(d, two)}`;
  const days = dow === undefined ? "" : `${written(dow, weekday)} `;
  if (day === undefined || dow === undefined) return { onCalendar: [`${days}${date(day)} ${time}`] };
  return { onCalendar: [`${date(day)} ${time}`, `${days}${date(undefined)} ${time}`] };
}
