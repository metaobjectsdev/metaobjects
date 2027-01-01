// The calendar/clock format rules stand in two places that must not drift: the GENERATED
// write check (DATE_REGEX_LITERAL / TIME_REGEX_LITERAL / TIMESTAMP_REGEX_LITERAL in
// codegen-ts's date-time-regex.ts, emitted as the anchored regex of every insert/update
// schema) and the RUNTIME row check (runtime-ts's validator-runner.ts, which mirrors the
// same rules). One list of good and bad texts, run against both surfaces for field.date,
// field.time and field.timestamp: every text must get the SAME answer from both.
//
// The good list is the spellings date-time-regex.ts says must pass or round-trips break
// (new Date().toISOString(), SQLite CURRENT_TIMESTAMP text, Postgres string-mode
// timestamptz output, an <input type="datetime-local"> value, a date alone); the bad list
// is what is not that kind of value at all.

import { describe, test, expect, beforeAll } from "bun:test";
import { DATE_REGEX_LITERAL, TIME_REGEX_LITERAL, TIMESTAMP_REGEX_LITERAL } from "@metaobjectsdev/codegen-ts/templates/date-time-regex";
import { InMemoryStringSource, MetaDataLoader, type MetaObject } from "@metaobjectsdev/metadata";
import { runValidators } from "@metaobjectsdev/runtime-ts";

/** The literals are JS regex literals as text — `/^…$/` — so strip the delimiters. */
function literalRegex(literal: string): RegExp {
  return new RegExp(literal.slice(1, -1));
}

const TEXTS: readonly string[] = [
  // Good — every spelling the generated check accepts.
  "2026-09-21T12:00:00.000Z",       // new Date().toISOString(); the @autoSet stamp
  "2026-09-20 12:00:00",            // SQLite CURRENT_TIMESTAMP text
  "2026-09-20 12:00:00.123456+00",  // Postgres string-mode timestamptz output
  "2026-09-21T12:00",               // an <input type="datetime-local"> value
  "2026-09-21",                     // a date alone (a timestamp: midnight UTC)
  "2026-09-21T12:00:00+05:30",      // a zoned instant
  "2026-09-21t12:00:00z",           // lowercase T and Z
  "2024-02-29",                     // a leap day
  "1999-01-01",
  "00:00",
  "12:30",
  "23:59",
  "12:30:45",
  "12:30:45.123",                   // a time with a fraction
  "12:30:00+05:00",                 // a time with an offset
  // Bad — not that kind of value at all.
  "",
  "next tuesday",
  "yesterday",
  "noon",
  "2026-02-30",                     // not a real calendar day
  "2023-02-29",                     // not a leap year
  "2026-13-45",
  "2026-9-21",                      // a one-digit month
  "2026/09/21",
  "25:00",
  "12:61",
  "12/30/2026",
  "2026-09-21T25:00",
];

const FIELDS = [
  { name: "date", field: "dueDate", literal: DATE_REGEX_LITERAL },
  { name: "time", field: "dueTime", literal: TIME_REGEX_LITERAL },
  { name: "timestamp", field: "createdAt", literal: TIMESTAMP_REGEX_LITERAL },
] as const;

describe("temporal format rules — the generated check and the runtime row check agree", () => {
  let entity: MetaObject;

  beforeAll(async () => {
    const loaded = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify({
      "metadata.root": {
        package: "parity",
        children: [{
          "object.entity": {
            name: "Temporal",
            children: [
              { "field.date": { name: "dueDate" } },
              { "field.time": { name: "dueTime" } },
              { "field.timestamp": { name: "createdAt" } },
            ],
          },
        }],
      },
    }))]);
    expect(loaded.errors).toEqual([]);
    entity = loaded.root.objects()[0]!;
  });

  test("one list, two surfaces: the same verdict for every text, for date, time and timestamp", () => {
    let accepted = 0;
    let refused = 0;
    for (const text of TEXTS) {
      for (const spec of FIELDS) {
        const generated = literalRegex(spec.literal).test(text);
        const runtime = runValidators(entity, { [spec.field]: text }).ok;
        expect(
          runtime,
          `the runtime row check and the generated ${spec.name} rule disagree on "${text}"`,
        ).toBe(generated);
      }
      if (runValidators(entity, { createdAt: text }).ok) accepted++;
      else refused++;
    }
    // The list is not vacuous: it carries texts both surfaces accept AND texts both refuse.
    expect(accepted).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });
});