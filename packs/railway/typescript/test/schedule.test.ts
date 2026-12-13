// What docs.railway.com/cron-jobs allows: five fields in UTC, runs five minutes apart or more.
import { expect, test } from "bun:test";
import { cronSchedule } from "../src/index.js";

test.each([
  ["30 1 * * *", "30 1 * * *"],
  ["*/5 * * * *", "*/5 * * * *"],
  ["0 9 * jan,JUL mon-fri", "0 9 * 1,7 1,2,3,4,5"],
  // Railway's page numbers Sunday 0; the model may say 7 or name it.
  ["0 0 * * 7", "0 0 * * 0"],
  ["0 0 * * sun", "0 0 * * 0"],
  // A minute step that divides no hour still leaves five minutes over the hour.
  ["5,55 * * * *", "5,55 * * * *"],
  // Close to midnight, on days that never follow each other.
  ["0,59 0,23 * * 1", "0,59 0,23 * * 1"],
])("%s", (schedule, cron) => {
  expect(cronSchedule(schedule)).toEqual({ cron });
});

test.each([
  ["* * * * *", "1 minute"],
  ["*/4 * * * *", "4 minutes"],
  // 57 past and on the hour: three minutes apart only across the hour.
  ["0,57 * * * *", "3 minutes"],
  // 23:58 and 00:00 the next day.
  ["58,0 0,23 * * *", "2 minutes"],
  ["@daily", "1 field"],
  ["0 0 L * *", '"L" is not a day of month'],
])("refuses %s", (schedule, why) => {
  const read = cronSchedule(schedule);
  expect("why" in read ? read.why : `kept as ${read.cron}`).toContain(why);
});
