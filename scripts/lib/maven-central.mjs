// The last step of a Java release: publish the deployment that `publish-java.yml` uploaded and
// Maven Central validated. Until this runs the files are at Central but not public, and the
// workflow cannot make them public by itself (`autoPublish` stays false in server/java/pom.xml).
//
// Central's publisher API: https://central.sonatype.org/publish/publish-portal-api/
// `status` is a POST that changes nothing; `deployment/<id>` is the one that publishes.
//
// The login is the `central` server of the Maven settings on this computer. It is read when it is
// needed, kept in memory, sent to Central only, and never part of a message.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const API = "https://central.sonatype.com/api/v1/publisher";
const POLL_MS = 15_000;
const POLLS = 240; // an hour

/** @param {string} s */
const unescapeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** The Authorization header for Central. @param {string} [settings] @returns {string} */
export function centralLogin(settings = join(homedir(), ".m2", "settings.xml")) {
  let xml;
  try {
    xml = readFileSync(settings, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  } catch {
    throw new Error("the Maven settings file (.m2/settings.xml in the home directory) cannot be read, so there is no login for Maven Central");
  }
  const server = [...xml.matchAll(/<server>([\s\S]*?)<\/server>/g)].map((m) => m[1] ?? "").find((s) => /<id>\s*central\s*<\/id>/.test(s));
  const [user, password] = ["username", "password"].map((tag) => {
    const value = unescapeXml((new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(server ?? "")?.[1] ?? "").trim());
    // `{…}` is Maven's encrypted form and `${…}` a reference; neither is a login by itself.
    return /^\{.*\}$|^\$\{.*\}$/.test(value) ? "" : value;
  });
  if (!user || !password) throw new Error("the Maven settings have no plain username and password for the server `central`");
  return `Bearer ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

/** The deployment a `publish-java.yml` log names. @param {string} log @returns {string} */
export function deploymentId(log) {
  const ids = [...new Set([...log.matchAll(/\bdeployment ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi)].map((m) => (m[1] ?? "").toLowerCase()))];
  if (ids.length !== 1 || ids[0] === undefined) throw new Error(`the publish-java log names ${ids.length} deployments, expected one`);
  return ids[0];
}

/** @param {string} path @param {string} login */
async function call(path, login) {
  const res = await fetch(`${API}/${path}`, { method: "POST", headers: { authorization: login }, signal: AbortSignal.timeout(30_000) });
  if (res.status === 401 || res.status === 403) throw new Error(`Maven Central refused the login of the server \`central\` (HTTP ${res.status})`);
  return res;
}

/** @typedef {{ deploymentState?: string, purls?: string[], errors?: unknown }} Status */

/** What Central says about a deployment, or `null` when it has none by that id. @param {string} id @param {string} login @returns {Promise<Status | null>} */
export async function deploymentStatus(id, login) {
  const res = await call(`status?id=${encodeURIComponent(id)}`, login);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Maven Central answered HTTP ${res.status} for deployment ${id}`);
  return /** @type {Status} */ (await res.json());
}

/**
 * Publish deployment `id` and wait until Central says it is out. Safe to run again at any point:
 * it publishes only what is validated and waiting, and only waits for what is already on its way.
 *
 * @param {{ id: string, version: string, artifacts: readonly string[], login: string, log: (line: string) => void }} release
 *   `version` is Maven's number; `artifacts` is everything the deployment may hold
 */
export async function publishDeployment({ id, version, artifacts, login, log }) {
  let asked = false;
  let unreachable = 0;
  for (let i = 0; i < POLLS; i++) {
    /** @type {Status | null} */
    let status;
    try {
      status = await deploymentStatus(id, login);
      unreachable = 0;
    } catch (e) {
      if (++unreachable >= 5) throw e;
      await new Promise((r) => setTimeout(r, POLL_MS));
      continue;
    }
    if (status === null) throw new Error(`Maven Central has no deployment ${id}`);
    const state = status.deploymentState;
    if (state === "FAILED") {
      throw new Error(`Maven Central rejected deployment ${id}, and nothing of it is public:\n  ${JSON.stringify(status.errors ?? "no reason given")}`);
    }
    if (state === "PUBLISHED") return;
    if (state === "VALIDATED" && !asked) {
      // Central does not always list the files (it answered with an empty list for a published
      // deployment), so an absent one is found later, at the public address. A wrong one stops here.
      const ours = artifacts.map((a) => `pkg:maven/com.metaobjects/${a}@${version}`);
      const foreign = (status.purls ?? []).filter((p) => !ours.includes(p.replace(/\?.*$/, "")));
      if (foreign.length > 0) throw new Error(`deployment ${id} holds something that is not this release, so it was not published:\n  ${foreign.join("\n  ")}`);
      const res = await call(`deployment/${encodeURIComponent(id)}`, login);
      if (!res.ok) throw new Error(`Maven Central answered HTTP ${res.status} to publishing deployment ${id}`);
      asked = true;
      log(`asked Maven Central to publish deployment ${id}`);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  throw new Error(`deployment ${id} is still not published after an hour. Run the same command again to keep waiting.`);
}
