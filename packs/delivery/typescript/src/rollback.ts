// What every pack's rollback.sh shares: its name, the sentences it answers with and its exit codes.
// How a host starts an older version is the pack's own; this module only keeps the answers alike.
//
// Exit 0: the older version runs and is healthy, or --list printed. 1: it does not, or there is none.
// 2: wrong use.

export const FILE_ROLLBACK = "rollback.sh";

/** How many good releases a host keeps, for the packs whose scripts keep them. */
export const KEPT_RELEASES = 5;

/** What going back leaves alone, in every script that does it and in each README. */
export const ROLLBACK_NOTE = "A rollback swaps code only: the database schema stays as the migration left it.";

/** The README section every script names when the older version may not fit the database. */
export const ROLLBACK_SECTION = "Go back a version";

/** How to change a table so that the version before still works, for each README. */
export const ROLLBACK_SCHEMA: readonly string[] = [
  "So write each migration so that the version before it still runs: add a column or a table in one release, and rename or drop the old one",
  "only in a later release, once you will not go back past the one that stopped using it.",
];

/** What a restored backup leaves behind, for each README that says how to put one back. */
export const ROLLBACK_NEW_TABLES =
  "A table that only the newer release created is not in the backup. Drop it before you put the backup back: otherwise it stays, the restore fails if it refers to an older table, and the newer release's migration fails on it the next time.";
