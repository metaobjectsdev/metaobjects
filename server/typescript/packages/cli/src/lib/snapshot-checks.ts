/** What a withheld text is replaced with, so a reader sees that there was one. */
export const WITHHELD =
  "withheld by meta metadata-snapshot: this text can quote a setting, a host name or stored data";

export interface SnapshotChecks {
  data: Record<string, unknown>;
  /** How many texts were replaced or left out. */
  withheld: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isGateRow(v: unknown): boolean {
  return isRecord(v) && typeof v["gate"] === "string" && typeof v["ran"] === "boolean" && typeof v["ok"] === "boolean";
}

/**
 * Read what `meta verify --format json` printed, for the snapshot's `checks` block.
 *
 * Four places in that output are not about the model alone, and a snapshot carries no setting
 * value and no data row (docs/features/metadata-snapshot-format.md, "What is never sent"):
 * a whole-model rule reads the project's settings and can quote one; a database gate that could
 * not run (also quoted by its `help` line), and the schema gate's findings, name the database's
 * host; and the uuid-values scan lists stored values. Those texts are withheld. Every verdict, code, path and count stays.
 *
 * Throws, naming what is wrong, on anything that is not that output.
 */
export function readSnapshotChecks(text: string): SnapshotChecks {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("it is not JSON");
  }
  if (!isRecord(data) || !Array.isArray(data["verify"]) || !data["verify"].every(isGateRow) || !Number.isInteger(data["exitCode"])) {
    throw new Error("it has no list of checks and exit code");
  }

  let withheld = 0;
  const withholdText = (row: unknown, key: string): void => {
    if (!isRecord(row) || row[key] === undefined) return;
    row[key] = WITHHELD;
    withheld++;
  };
  const rows = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

  const modelRules = data["modelRules"];
  if (isRecord(modelRules)) for (const row of rows(modelRules["rows"])) withholdText(row, "message");
  const errorTexts = rows(data["errors"]).flatMap((row) =>
    isRecord(row) && typeof row["error"] === "string" ? [row["error"]] : [],
  );
  for (const row of rows(data["errors"])) withholdText(row, "error");
  if (Array.isArray(data["help"])) {
    data["help"] = data["help"].map((line) => {
      if (typeof line !== "string" || !errorTexts.some((t) => line.includes(t))) return line;
      withheld++;
      return WITHHELD;
    });
  }
  const drift = data["schemaDrift"];
  if (isRecord(drift) && Array.isArray(drift["findings"])) {
    withheld += drift["findings"].length;
    drift["findings"] = drift["findings"].map(() => WITHHELD);
  }
  for (const row of rows(data["uuidValues"])) {
    withholdText(row, "reason");
    if (isRecord(row) && Array.isArray(row["samples"]) && row["samples"].length > 0) {
      withheld += row["samples"].length;
      row["samples"] = [];
    }
  }
  return { data, withheld };
}
