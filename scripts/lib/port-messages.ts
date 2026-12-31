// What each language's tool says when a user asks for a feature the language lacks (ADR-0078). The
// words come from the gaps of the capability list. Every tool ships its own file and only looks a
// text up, so the six cannot say different things.
import type { CapabilityList, CapabilityRow, GeneratorManifest, TypeRegistryEntry } from "../../server/typescript/packages/sdk/src/agent-context/capabilities.js";
import { joinNames } from "../../server/typescript/packages/sdk/src/agent-context/joined-capabilities.js";
import { RETIRED_COMMANDS } from "./port-inventories.js";
import { type Gap, LANGUAGES, type Row, TOLD_STATES } from "../port-answers.mjs";

/** The public page every message ends with. Its anchors are the ids of the rows. */
const PAGE = "https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/language-differences.md#";

/** Where each language's tool keeps its file, relative to the repository root. */
export const MESSAGE_FILES: Record<string, string> = {
  typescript: "server/typescript/packages/codegen-ts/src/port-gaps.generated.ts",
  csharp: "server/csharp/MetaObjects.Codegen/port-gaps.json",
  java: "server/java/codegen-base/src/main/resources/metaobjects/port-gaps/java.json",
  kotlin: "server/java/codegen-base/src/main/resources/metaobjects/port-gaps/kotlin.json",
  python: "server/python/src/metaobjects/port_gaps.json",
  rust: "server/rust/metaobjects-codegen/src/port-gaps.json",
};

/** One word of a model: a type, one of its subtypes, and an attribute it has or has not. */
export interface ModelWord { type: string; subType?: string; attr?: string; value?: string; without?: string }

export interface PortMessages {
  /** By the name of a generator that this language does not ship. */
  generators: Record<string, string>;
  /** By the name of a command that this language's tool does not have. */
  commands: Record<string, string>;
  /** By setting: the text of a warning, or, under `stops`, of an error. */
  settings: Record<string, string>;
  stops: Record<string, string>;
  /** `{object}` in the message stands for the first objects that use the word. */
  words: Array<{ match: ModelWord[]; message: string }>;
}

/** Marks where a tool writes the names of the objects that use a word. */
const OBJECT = "{object}";

/** `source.rdb[@kind=storedProc]`, `relationship.*[!@through]` or `layout.dataGrid`. */
export function parseWord(text: string): ModelWord | undefined {
  const m = /^(\w+)\.(\w+|\*)(?:\[(!?)@(\w+)(?:=(\w+))?\])?$/.exec(text);
  if (m === null) return undefined;
  const [, type = "", subType = "", not, attr, value] = m;
  return {
    type,
    ...(subType === "*" ? {} : { subType }),
    ...(attr === undefined ? {} : not === "!" ? { without: attr } : { attr }),
    ...(value === undefined ? {} : { value }),
  };
}

const sentenceStart = (text: string): string => (/^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text);

/** The languages that have a feature, as a sentence: "It works in TypeScript and C#, and partly in Kotlin. " */
function worksIn(have: string[], row: Row, names: Record<string, string>): string {
  const state = (l: string): string | undefined => stated(row, l)?.state;
  const full = have.filter((l) => state(l) === undefined).map((l) => names[l] ?? l);
  const partly = have.filter((l) => state(l) === "partly").map((l) => names[l] ?? l);
  if (full.length === 0) return partly.length === 0 ? "" : `It works partly in ${joinNames(partly)}. `;
  return `It works in ${joinNames(full)}${partly.length === 0 ? "" : `, and partly in ${joinNames(partly)}`}. `;
}

/** A language's written gap: its own, or, for Kotlin, the one it takes from Java. */
function stated(row: Row, language: string): Gap | undefined {
  const gap = row.gaps[language];
  return gap?.state === undefined && gap?.through !== undefined ? row.gaps[gap.through] : gap;
}

const told = (gap: Gap | undefined): gap is Gap => gap?.state !== undefined && TOLD_STATES.includes(gap.state);

export interface MessageInput {
  list: CapabilityList;
  /** The rows of the list with one gap per language. */
  rows: Row[];
  manifest: GeneratorManifest;
  registry: TypeRegistryEntry[];
  settings: string[];
  commands: Record<string, string[]>;
  names: Record<string, string>;
}

export interface MessageOutput {
  messages: Record<string, PortMessages>;
  /** The languages whose message file names each row. */
  asks: Record<string, string[]>;
  problems: string[];
}

/** Every language's messages, and every told gap that neither has one nor says why it is quiet. */
export function buildPortMessages(input: MessageInput): MessageOutput {
  const { list, manifest, registry, names } = input;
  const problems: string[] = [];
  const messages: Record<string, PortMessages> = {};
  const asks: Record<string, Set<string>> = {};
  const byId = new Map(input.rows.map((r) => [r.id, r]));
  const quietRows = new Map(list.rows.map((r) => [r.id, r.quiet]));

  for (const language of LANGUAGES) {
    const name = names[language] ?? language;
    const out: PortMessages = { generators: {}, commands: {}, settings: {}, stops: {}, words: [] };
    messages[language] = out;
    const covered = new Set<string>();
    const ships = (g: string): boolean => manifest.generators[g]?.ports.includes(language) === true;
    const isQuiet = (id: string, gap: Gap): boolean => (gap.quiet ?? quietRows.get(id) ?? "").trim() !== "";
    const tell = (id: string): void => { covered.add(id); (asks[id] ??= new Set()).add(language); };
    const text = (subject: string, have: string[], row: Row, fallback?: string): string => {
      const gap = stated(row, language);
      // A quiet gap is about something else than what the user asked for, so its reason would not help.
      const own = told(gap) && !(fallback !== undefined && isQuiet(row.id, gap));
      const instead = own ? gap.instead : fallback;
      return `${subject} ${own && gap.why !== undefined ? `${gap.why} ` : ""}${worksIn(have.filter((l) => l !== language), row, names)}` +
        `${instead === undefined ? "" : `Instead: ${sentenceStart(instead.replace(/\.$/, ""))}. `}All differences: ${PAGE}${row.id}`;
    };

    for (const [generator, { ports }] of Object.entries(manifest.generators)) {
      if (ports.includes(language)) continue;
      const row = rowOfGenerator(list.rows, byId, generator, language, ships);
      if (row === undefined) continue;
      const alternatives = (row.generators ?? []).filter(ships).map((g) => `\`${g}\``);
      out.generators[generator] = text(`the generator "${generator}" is not available in ${name}.`, LANGUAGES.filter((l) => ports.includes(l)),
        byId.get(row.id)!, alternatives.length === 0 ? undefined : `use the ${name} generator ${joinNames(alternatives, "or")}.`);
      tell(row.id);
    }

    for (const row of list.rows) {
      const joined = byId.get(row.id)!;
      for (const command of row.commands ?? []) {
        if (RETIRED_COMMANDS.includes(command) || input.commands[language]?.includes(command) === true) continue;
        // Maven itself answers for a goal its plugin does not have, and Kotlin has no other tool.
        if (language === "kotlin") { covered.add(row.id); continue; }
        out.commands[command] = text(`the command "${command}" is not available in ${name}.`,
          LANGUAGES.filter((l) => input.commands[l]?.includes(command) === true), joined, `run \`npx meta ${command}\`, which reads the same model.`);
        tell(row.id);
      }

      const gap = stated(joined, language);
      if (!told(gap)) continue;
      const have = LANGUAGES.filter((l) => !["missing", "refused", "untested"].includes(stated(joined, l)?.state ?? ""));
      const not = gap.state === "partly" ? "only partly available" : "not available";
      const words: ModelWord[] = [];
      for (const what of gap.tells ?? []) {
        if (input.settings.some((s) => s === what || s.startsWith(`${what}.`))) {
          (gap.state === "refused" ? out.stops : out.settings)[what] = text(`the setting "${what}" in .metaobjects/config.json is ${not} in ${name}.`, have, joined);
          continue;
        }
        const word = parseWord(what);
        if (word === undefined || !registry.some((t) => t.type === word.type && (word.subType === undefined || t.subType === word.subType))) {
          problems.push(`${row.id}: ${language} tells about "${what}", which is no setting and no word of a model`);
        } else words.push(word);
      }
      if (words.length > 0) {
        const message = text(`${OBJECT} uses a feature that is ${not} in ${name}: ${sentenceStart(row.capability)}.`, have, joined);
        out.words.push({ match: words, message });
      }
      if (gap.tells !== undefined) tell(row.id);
      else if (!covered.has(row.id) && !isQuiet(row.id, gap)) {
        problems.push(`${row.id}: ${language} has a gap, and its tool says nothing to a user who asks for the feature. ` +
          "Name the setting or the word that asks for it under tells, or write why it says nothing under quiet.");
      }
    }
  }
  return { messages, asks: Object.fromEntries(Object.entries(asks).map(([id, ls]) => [id, LANGUAGES.filter((l) => ls.has(l))])), problems };
}

/**
 * The row that says most about a generator this language does not ship: the narrowest row the
 * language lacks as a whole; else the narrowest it has through another generator; else the first.
 */
function rowOfGenerator(rows: CapabilityRow[], byId: Map<string, Row>, generator: string, language: string, ships: (g: string) => boolean): CapabilityRow | undefined {
  const named = rows.filter((r) => r.generators?.includes(generator) === true)
    .sort((a, b) => a.generators!.length - b.generators!.length);
  const gap = (r: CapabilityRow): boolean => told(stated(byId.get(r.id)!, language));
  const another = (r: CapabilityRow): boolean => r.generators!.some(ships);
  return named.find((r) => gap(r) && !another(r)) ?? named.find((r) => !gap(r) && another(r)) ?? named[0];
}

const NOTE = "GENERATED from agent-context/shared/capabilities.yaml by scripts/build-port-answers.ts. Do not edit.";

/** A language's file as it is written. */
export function renderMessages(language: string, messages: PortMessages): string {
  if (language !== "typescript") return `${JSON.stringify({ $comment: NOTE, ...messages }, null, 1)}\n`;
  // The TypeScript tool lacks generators only, and its packages ship no JSON file.
  return `// ${NOTE}\n\n/** What \`meta\` says about a generator that only another language ships, by its name. */\n` +
    `export const OTHER_LANGUAGES_GENERATORS: Readonly<Record<string, string>> = ${JSON.stringify(messages.generators, null, 2)};\n`;
}
