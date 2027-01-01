// What a release puts in the registries that have no list of their own to read, and where each
// file is once it is live. Shared by `scripts/publish-release.mjs` (which waits for them) and
// `scripts/release-verify.mjs` (which reports on them). npm's list is scripts/publish-set.mjs.

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The packages `.github/workflows/publish-csharp.yml` packs, as nuget.org's file addresses spell them. */
export const NUGET_PACKAGES = ["metaobjects", "metaobjects.render", "metaobjects.codegen", "metaobjects.aspnetcore", "metaobjects.cli"];

/** The parent POM and every module of the Java reactor, read from it. @param {string} root @returns {string[]} */
export function mavenArtifacts(root) {
  const pom = readFileSync(join(root, "server/java/pom.xml"), "utf8");
  return ["metaobjects", ...[...pom.matchAll(/<module>([^<]+)<\/module>/g)].map((m) => `metaobjects-${m[1]}`)];
}

/** @param {string} name @param {string} version */
export const npmUrl = (name, version) => `https://registry.npmjs.org/${name.replace("/", "%2f")}/${version}`;
/** @param {string} version PyPI's spelling */
export const pypiUrl = (version) => `https://pypi.org/pypi/metaobjects/${version}/json`;
/** @param {string} id @param {string} version */
export const nugetUrl = (id, version) => `https://api.nuget.org/v3-flatcontainer/${id}/${version}/${id}.${version}.nupkg`;
/** @param {string} artifact @param {string} version Maven's own number */
export const mavenUrl = (artifact, version) =>
  `https://repo1.maven.org/maven2/com/metaobjects/${artifact}/${version}/${artifact}-${version}.pom`;

/**
 * Which of `urls` do not exist. Any answer but "yes" and "no" is an error: a registry that is down
 * must not read as one that lacks the release.
 * @param {readonly string[]} urls
 * @returns {Promise<string[]>}
 */
export async function missing(urls) {
  const found = await Promise.all(urls.map(async (url) => {
    const res = await fetch(url, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (res.status !== 200 && res.status !== 404) throw new Error(`HTTP ${res.status} from ${url}`);
    return res.status === 200;
  }));
  return urls.filter((_, i) => !found[i]);
}
