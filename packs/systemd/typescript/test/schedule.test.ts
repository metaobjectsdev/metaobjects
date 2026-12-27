// Cron to OnCalendar, and that systemd elapses exactly when the cron expression matches.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { onCalendar } from "../src/index.js";
import { LIVE } from "./golden.js";

const EXACT: Record<string, string[]> = {
  "* * * * *": ["*-*-* *:*:00 UTC"],
  "*/10 * * * *": ["*-*-* *:00,10,20,30,40,50:00 UTC"],
  "*/25 * * * *": ["*-*-* *:00,25,50:00 UTC"],
  "5 4 * * *": ["*-*-* 04:05:00 UTC"],
  "0 9-17/4 * * 1-5": ["Mon..Fri *-*-* 09,13,17:00:00 UTC"],
  "0 0 1 jan,JUL *": ["*-01,07-01 00:00:00 UTC"],
  "0 0 * * 5-7": ["Fri..Sun *-*-* 00:00:00 UTC"],
  "0 0 * * 0-2": ["Mon,Tue,Sun *-*-* 00:00:00 UTC"],
  "0 0 * * sun-tue": ["Mon,Tue,Sun *-*-* 00:00:00 UTC"],
  "0 0 * * 0-6": ["Mon..Sun *-*-* 00:00:00 UTC"],
  "0 0 * * */1": ["Mon..Sun *-*-* 00:00:00 UTC"],
  "0 0 * * mon-7": ["Mon..Sun *-*-* 00:00:00 UTC"],
  "0 0 * * 0": ["Sun *-*-* 00:00:00 UTC"],
  "0 0 * * 7": ["Sun *-*-* 00:00:00 UTC"],
  "30 2 1,15 * 1": ["*-*-01,15 02:30:00 UTC", "Mon *-*-* 02:30:00 UTC"],
};

test.each(Object.entries(EXACT))("%s", (cron, expected) => {
  expect(onCalendar(cron)).toEqual({ onCalendar: expected });
});

test.each([
  ["@daily", "1 field"],
  ["0 0 * * * *", "6 fields"],
  ["60 * * * *", "minute 60 is outside 0 to 59"],
  ["0 0 0 * *", "day of month 0 is outside 1 to 31"],
  ["0 22-2 * * *", "ends before it starts"],
  ["5/15 * * * *", "5-59/15"],
  ["*/0 * * * *", "steps by 0"],
  ["0 0 L * *", '"L" is not a day of month'],
  ["0 0 * * 1#2", '"1#2" is not a day of week'],
  ["0 0 */2 * 1", "cron implementations disagree"],
  ["0 0 1 * */2", "cron implementations disagree"],
])("%s has no exact form, and says why", (cron, why) => {
  const r = onCalendar(cron);
  expect("why" in r && r.why).toContain(why);
});

const CALENDAR = spawnSync("systemd-analyze", ["calendar", "*-*-* 00:00:00 UTC"]).status === 0;

/** The next `n` times one OnCalendar value elapses after `base`, from systemd itself. */
function elapses(value: string, base: string, n: number): number[] {
  const r = spawnSync("systemd-analyze", ["calendar", `--base-time=${base}`, `--iterations=${n}`, value], {
    encoding: "utf8",
    env: { PATH: process.env["PATH"], TZ: "UTC", LC_ALL: "C" },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return [...r.stdout.matchAll(/(?:Next elapse|Iteration? #\d+|Iter\. #\d+): \w+ (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC/g)].map((m) => Date.parse(`${m[1]}T${m[2]}Z`));
}

/** A second reading of cron, by minute, with the either-day rule. */
function cronMatches(cron: string, at: Date): boolean {
  const names = { jan: "1", jul: "7", sun: "0", mon: "1", tue: "2" } as Record<string, string>;
  const [mi, h, d, mo, w] = cron.toLowerCase().replace(/[a-z]{3}/g, (s) => names[s]!).split(" ") as [string, string, string, string, string];
  const hit = (f: string, v: number, start: number): boolean =>
    f.split(",").some((p) => {
      const [range, step = "1"] = p.split("/") as [string, string?];
      const [lo, hi] = range === "*" ? [start, 99] : range.includes("-") ? range.split("-").map(Number) : [Number(range), Number(range)];
      return v >= lo! && v <= hi! && (v - lo!) % Number(step) === 0;
    });
  const dom = hit(d, at.getUTCDate(), 1);
  const dow = hit(w, at.getUTCDay(), 0) || (at.getUTCDay() === 0 && w !== "*" && hit(w, 7, 0));
  const day = d !== "*" && w !== "*" ? dom || dow : dom && dow;
  return hit(mi, at.getUTCMinutes(), 0) && hit(h, at.getUTCHours(), 0) && hit(mo, at.getUTCMonth() + 1, 1) && day;
}

test.skipIf(!CALENDAR && !LIVE).each(Object.keys(EXACT))("systemd elapses exactly when cron runs: %s", (cron) => {
  const base = Date.parse("2027-01-30T23:59:30Z");
  const n = 10;
  const c = onCalendar(cron);
  if (!("onCalendar" in c)) throw new Error("no exact form");
  const ours = [...new Set(c.onCalendar.flatMap((v) => elapses(v, "2027-01-30 23:59:30 UTC", n)))].sort((a, b) => a - b).slice(0, n);
  expect(ours.length).toBe(n);
  const cronTimes: number[] = [];
  for (let t = base + 30_000; cronTimes.length < n; t += 60_000) if (cronMatches(cron, new Date(t))) cronTimes.push(t);
  expect(ours).toEqual(cronTimes);
});

test("onCalendar writes the given IANA time zone", () => {
  expect(onCalendar("30 17 * * *", "America/New_York")).toEqual({ onCalendar: ["*-*-* 17:30:00 America/New_York"] });
});

test.skipIf(!CALENDAR && !LIVE)("a job at 17:30 America/New_York elapses at 17:30 local time in winter and summer", () => {
  const cal = onCalendar("30 17 * * *", "America/New_York");
  if (!("onCalendar" in cal)) throw new Error("no exact form");
  const value = cal.onCalendar[0]!;
  // EST (UTC-5) in January: 17:30 local = 22:30 UTC.
  expect(elapses(value, "2027-01-15 00:00:00 UTC", 1)).toEqual([Date.parse("2027-01-15T22:30:00Z")]);
  // EDT (UTC-4) in July: 17:30 local = 21:30 UTC.
  expect(elapses(value, "2027-07-15 00:00:00 UTC", 1)).toEqual([Date.parse("2027-07-15T21:30:00Z")]);
});

test.skipIf(!CALENDAR && !LIVE)("daylight-saving clock changes: spring gap is skipped, autumn repeat runs once", () => {
  // 2027-03-14: America/New_York jumps 02:00 -> 03:00; 02:30 does not exist that day and is skipped.
  const spring = onCalendar("30 2 * * *", "America/New_York");
  if (!("onCalendar" in spring)) throw new Error("no exact form");
  expect(elapses(spring.onCalendar[0]!, "2027-03-13 00:00:00 UTC", 2)).toEqual([
    Date.parse("2027-03-13T07:30:00Z"),
    Date.parse("2027-03-15T06:30:00Z"),
  ]);
  // 2027-11-07: America/New_York repeats 01:00..02:00; 01:30 runs once at the first (EDT) occurrence.
  const autumn = onCalendar("30 1 * * *", "America/New_York");
  if (!("onCalendar" in autumn)) throw new Error("no exact form");
  expect(elapses(autumn.onCalendar[0]!, "2027-11-06 00:00:00 UTC", 3)).toEqual([
    Date.parse("2027-11-06T05:30:00Z"),
    Date.parse("2027-11-07T05:30:00Z"),
    Date.parse("2027-11-08T06:30:00Z"),
  ]);
});
