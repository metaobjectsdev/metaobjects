// Lists the public JVM surface (Java and Kotlin) of a set of jars or class directories: every
// public class, keyed by its binary name with `$` read as `.`, with the names of its public and
// protected members (methods and fields by name, overloads collapsed; a constructor as the
// class's simple name). Protected members count because an adopter's own generator subclasses
// ours. Compiler-made names (anything carrying `$` or `-`: Kotlin's `$default` bridges, mangled
// inline-class functions, synthetic accessors) and anonymous classes are not surface.
//
// It reads class files through the JDK's own `javap`, so it needs nothing the JDK does not ship.
// Signature changes are not seen: a member is gone only when no overload of its name is left.
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const BATCH = 400;
const HEADER = /^(?:(public|protected)\s+)?(?:(?:abstract|final|static|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+([^\s<]+)/;

/** Class names (binary, dotted) in a jar or a directory of classes. @param {string} root @returns {string[]} */
function classNames(root) {
  /** @type {string[]} */
  let paths;
  if (statSync(root).isDirectory()) {
    const found = /** @type {string[]} */ ([]);
    paths = found;
    const walk = (/** @type {string} */ d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".class")) found.push(relative(root, p));
      }
    };
    walk(root);
  } else {
    paths = execFileSync("jar", ["tf", root], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").filter((p) => p.endsWith(".class"));
  }
  return paths
    .map((p) => p.replace(/\.class$/, "").split(/[\\/]/).join("."))
    .filter((n) => !/(^|\.)(module-info|package-info)$/.test(n) && !/\$\d/.test(n) && !n.startsWith("META-INF"))
    .sort();
}

/** The member name a javap member line declares, or undefined for one that is not surface.
 * @param {string} line @param {string} simpleName @returns {string | undefined} */
function memberName(line, simpleName) {
  const body = line.trim().replace(/;$/, "");
  if (body === "static {}" || body === "") return undefined;
  const paren = body.indexOf("(");
  const head = (paren === -1 ? body : body.slice(0, paren)).replace(/<[^<>]*(?:<[^<>]*>[^<>]*)*>/g, "");
  const name = head.trim().split(/\s+/).pop() ?? "";
  if (name === "" || /[$-]/.test(name)) return undefined;
  // A constructor prints as the class's binary name.
  return name.includes(".") ? simpleName : name;
}

/** `{ entries: { "<class>": [members] } }` for the given jars / class directories.
 * @param {string[]} roots @returns {{ entries: Record<string, string[]>, unimportable: Record<string, string> }} */
export function listJvmSurface(roots) {
  /** @type {Record<string, string[]>} */
  const entries = {};
  for (const root of roots) {
    const names = classNames(root);
    for (let i = 0; i < names.length; i += BATCH) {
      const out = execFileSync("javap", ["-protected", "-cp", root, ...names.slice(i, i + BATCH)],
        { encoding: "utf8", maxBuffer: 1 << 28 });
      /** @type {string | undefined} */
      let current;
      for (const line of out.split("\n")) {
        const h = line.match(HEADER);
        if (h && !line.startsWith(" ")) {
          const binary = String(h[2]);
          current = h[1] && !/[$]\d/.test(binary) ? binary.replaceAll("$", ".") : undefined;
          if (current !== undefined) entries[current] ??= [];
          continue;
        }
        if (current === undefined || !line.startsWith("  ")) continue;
        const simple = current.slice(current.lastIndexOf(".") + 1);
        const m = memberName(line, simple);
        const members = entries[current] ??= [];
        if (m !== undefined && !members.includes(m)) members.push(m);
      }
    }
  }
  for (const members of Object.values(entries)) members.sort();
  return { entries, unimportable: {} };
}
