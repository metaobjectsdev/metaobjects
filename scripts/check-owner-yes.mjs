#!/usr/bin/env node
// The first step of each core publish workflow: is there a yes from the owner for exactly the
// version this run is about to publish?
//
//   OWNER_YES=1.5.0 node scripts/check-owner-yes.mjs <npm|python|csharp|java> [<version override>]
//
// The workflow passes its `owner_yes` input in OWNER_YES. It names the release version, so the
// Java run compares its committed 8.5.0 with a yes to 1.5.0. Rules: scripts/lib/owner-yes.mjs.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PORTS } from "./check-release-tag.mjs";
import { portVersion } from "./lib/owner-yes.mjs";

const [port = "", override = ""] = process.argv.slice(2);
const yes = process.env.OWNER_YES ?? "";

/** @returns {string | null} */
function refusal() {
  if (!Object.hasOwn(PORTS, port)) return `unknown port '${port}' (expected ${Object.keys(PORTS).join(", ")})`;
  const spec = PORTS[/** @type {keyof typeof PORTS} */ (port)];
  const publishing = override || spec.read(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", spec.file), "utf8"));
  if (!publishing) return `no version found in ${spec.file}`;
  const named = /^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(yes) ? portVersion(port, yes) : null;
  if (named === publishing) return null;
  return `this run would publish ${port} ${publishing}, but ${yes ? `the owner's yes names ${yes}` : "it has no yes from the owner"}. Nothing was published.\n` +
    "  Only the owner gives it. With their yes, pass the release version, as npm spells it, in `owner_yes`.";
}

const why = refusal();
if (why !== null) {
  console.error(`✗ ${why}`);
  process.exit(1);
}
console.log(`✓ the owner's yes names ${yes}, the release this run publishes`);
