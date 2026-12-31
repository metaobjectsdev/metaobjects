// What a user can ask any of the six tools for, read from the code that answers (ADR-0078): the
// settings of `.metaobjects/config.json` and the commands of each language's tool. The other
// inventories (generators, model words, shared test folders) are already files.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigSchema } from "../../server/typescript/packages/sdk/src/config.js";

interface SchemaDef { type: string; innerType?: SchemaNode; shape?: Record<string, SchemaNode> }
interface SchemaNode { _zod: { def: SchemaDef } }

/** Every setting, dotted (`timers.generate`), in the schema's order. */
export function settingNames(schema: SchemaNode = ConfigSchema as unknown as SchemaNode, at = ""): string[] {
  let def = schema._zod.def;
  while (def.innerType !== undefined) def = def.innerType._zod.def;
  if (def.type !== "object" || def.shape === undefined) return [at];
  return Object.entries(def.shape).flatMap(([key, value]) => settingNames(value, at === "" ? key : `${at}.${key}`));
}

/** Where each tool dispatches its commands. Java's and Kotlin's is one Maven plugin. */
const MOJOS = "server/java/maven-plugin/src/main/java/com/metaobjects/mojo";
const TOOLS: Array<{ tool: string; path: string; command: RegExp }> = [
  { tool: "meta", path: "server/typescript/packages/cli/src/index.ts", command: /^ {4}case "([a-z][a-z-]*)":/gm },
  { tool: "dotnet meta", path: "server/csharp/MetaObjects.Cli/Program.cs", command: /^ {4}"([a-z][a-z-]*)" =>/gm },
  { tool: "metaobjects", path: "server/python/src/metaobjects/cli.py", command: /\bsub\.add_parser\(\s*"([a-z][a-z-]*)"/g },
  { tool: "cargo meta", path: "server/rust/metaobjects-cli/src/lib.rs", command: /^ {8}\("([a-z][a-z-]*)", Host::\w+\) =>/gm },
  { tool: "mvn metaobjects", path: MOJOS, command: /@Mojo\(\s*name\s*=\s*"([a-z][a-z-]*)"/g },
];

/** One command under two names. */
const SAME_COMMAND: Record<string, string> = { generate: "gen" };

/** Every command any tool answers, sorted. Throws when a tool's table cannot be found. */
export function commandNames(repoRoot: string): string[] {
  const all = new Set<string>();
  for (const { tool, path, command } of TOOLS) {
    const abs = join(repoRoot, path);
    const files = path === MOJOS ? readdirSync(abs).filter((f) => f.endsWith(".java")).map((f) => join(abs, f)) : [abs];
    const found = files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(command)].map((m) => m[1]!));
    if (found.length === 0) throw new Error(`no command of \`${tool}\` found in ${path}: its dispatch moved, so update scripts/lib/port-inventories.ts`);
    for (const name of found) all.add(SAME_COMMAND[name] ?? name);
  }
  return [...all].sort();
}
