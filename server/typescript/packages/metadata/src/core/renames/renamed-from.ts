// `@renamedFrom` (ADR-0076): reading the map, and the five load-time checks on it.
//
// An old name is one string of dot-joined parts; several are separated by commas. A part
// that holds a dot or a comma is written in double quotes, with "" for a double quote.
//
// Whether an old column or table is still in a database is NOT a loader question:
// `meta migrate` decides it. The loader checks only what the model alone can answer.

import type { MetaData } from "../../shared/meta-data.js";
import { ParseError, type ErrorCode } from "../../errors.js";
import type { NameFacet } from "../../validation-types.js";
import type { TypeRegistry } from "../../registry.js";
import { TYPE_FIELD, TYPE_METADATA, TYPE_SOURCE } from "../../shared/base-types.js";
import { PACKAGE_SEPARATOR } from "../../shared/structural.js";
import { FIELD_ATTR_COLUMN } from "../../persistence/db/db-constants.js";
import {
  PHYSICAL_NAME_ATTR_BY_KIND,
  SOURCE_ATTR_SCHEMA,
  SOURCE_ATTR_TABLE,
  SOURCE_ATTR_VIEW,
  SOURCE_ROLE_PRIMARY,
} from "../../persistence/source/source-constants.js";
import { isRdbSource } from "../../shared/node-guards.js";
import type { MetaSource } from "../../persistence/source/meta-source.js";
import { resolveColumnName } from "../../naming.js";
import {
  ATTR_RENAMED_FROM,
  RENAMED_FROM_DEFAULT_SCHEMA,
  RENAMED_FROM_KEY_NAME,
} from "./renames-constants.js";

/** The parts of one old name, unquoted: `public.customers.email` is three. */
export type OldName = readonly string[];

/** One key of a `@renamedFrom` map with every old name its value lists. */
export interface RenamedFromEntry {
  readonly key: string;
  readonly oldNames: readonly OldName[];
}

/**
 * The old names one value lists, or `undefined` when the text is not a list of dotted names
 * (an empty part, an unclosed quote, text beside a quoted part).
 */
export function parseOldNames(text: string): OldName[] | undefined {
  const names: string[][] = [];
  let parts: string[] = [];
  let current = "";
  let quoted = false;
  let inQuotes = false;
  const endPart = (): boolean => {
    const part = quoted ? current : current.trim();
    current = "";
    quoted = false;
    if (part === "") return false;
    parts.push(part);
    return true;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch !== '"') current += ch;
      else if (text[i + 1] === '"') { current += ch; i++; }
      else inQuotes = false;
    } else if (ch === '"') {
      if (quoted || current.trim() !== "") return undefined;
      current = "";
      quoted = true;
      inQuotes = true;
    } else if (ch === "." || ch === ",") {
      if (!endPart()) return undefined;
      if (ch === ",") { names.push(parts); parts = []; }
    } else if (!quoted) {
      current += ch;
    } else if (ch.trim() !== "") {
      return undefined;
    }
  }
  if (inQuotes || !endPart()) return undefined;
  names.push(parts);
  return names;
}

/** An old name as it is written: a part holding a dot, a comma, a quote or outer space is quoted. */
export function formatOldName(parts: OldName): string {
  return parts
    .map((p) => (/[.,"]/.test(p) || p.trim() !== p ? `"${p.replace(/"/g, '""')}"` : p))
    .join(".");
}

/** The entries written ON this node, in key order. Keys whose value does not parse are left out. */
export function renamedFromEntries(node: MetaData): RenamedFromEntry[] {
  // ADR-0039: own — a rename is a fact about the node that declares it. Read through `extends`,
  // one renamed base would claim its old name once for every child.
  const raw = node.ownAttrs().get(ATTR_RENAMED_FROM);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
  const entries: RenamedFromEntry[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const oldNames = typeof value === "string" ? parseOldNames(value) : undefined;
    if (oldNames !== undefined) entries.push({ key, oldNames });
  }
  return entries;
}

/** The old names a node lists under one key. */
export function oldNamesOf(node: MetaData, key: string): readonly OldName[] {
  return renamedFromEntries(node).find((e) => e.key === key)?.oldNames ?? [];
}

/** True for a node written directly under the root: its name carries its package. */
function isTopLevel(node: MetaData): boolean {
  return node.parent === undefined || node.parent.type === TYPE_METADATA;
}

/** A node's present name in full, as parts: `["acme::crm::Customer", "email"]`. */
export function presentNamePath(node: MetaData): string[] {
  return isTopLevel(node) ? [node.resolutionKey()] : [...presentNamePath(node.parent!), node.name];
}

/** The marked attributes a node may use as a key, with the form each declares. */
export function nameKeys(node: MetaData, registry: TypeRegistry): Map<string, NameFacet> {
  const keys = new Map<string, NameFacet>();
  for (const attr of [...registry.getCommonAttrs(), ...registry.attrsOf(node.type, node.subType)]) {
    if (attr.names !== undefined) keys.set(attr.name, attr.names);
  }
  return keys;
}

function schemaOf(source: MetaSource): string {
  // ADR-0039: resolving — an inherited source's @schema lives on the super node.
  const schema = source.attr(SOURCE_ATTR_SCHEMA);
  return typeof schema === "string" && schema !== "" ? schema : RENAMED_FROM_DEFAULT_SCHEMA;
}

/**
 * The present value of a marked attribute in its full form, or `undefined` when the model alone
 * does not say (a column of a field on an abstract base: it depends on who extends it).
 */
export function presentFullName(node: MetaData, key: string): string[] | undefined {
  if (node.type === TYPE_FIELD && key === FIELD_ATTR_COLUMN) {
    const source = node.parent?.children().find((c): c is MetaSource => isRdbSource(c) && c.role === SOURCE_ROLE_PRIMARY);
    if (source === undefined || node.parent?.isAbstract === true) return undefined;
    return [schemaOf(source), source.physicalName, resolveColumnName(node)];
  }
  // ADR-0039: resolving — the item's present value, wherever it is declared.
  const value = node.attr(key);
  if (node.type === TYPE_SOURCE && isRdbSource(node) && (key === SOURCE_ATTR_TABLE || key === SOURCE_ATTR_VIEW)) {
    const name = PHYSICAL_NAME_ATTR_BY_KIND.get(node.effectiveKind) === key ? node.physicalName : value;
    return typeof name === "string" && name !== "" ? [schemaOf(node), name] : undefined;
  }
  return typeof value === "string" && value !== "" ? (parseOldNames(value)?.[0]?.slice() ?? [value]) : undefined;
}

function label(node: MetaData): string {
  const head = `${node.type}.${node.subType}`;
  if (node.name !== "") return `${head} '${presentNamePath(node).join(".")}'`;
  // A source is often written without a name: say whose it is.
  const owner = node.parent;
  return owner !== undefined && owner.type !== TYPE_METADATA ? `${head} of '${presentNamePath(owner).join(".")}'` : head;
}

/** What a caller must write for the `name` key on this node: `pkg::Object.member`. */
function nameForm(node: MetaData): string {
  const depth = presentNamePath(node).length;
  if (depth === 1) return "pkg::Object";
  return ["pkg::Object", ...Array.from({ length: depth - 1 }, () => "member")].join(".");
}

/** The five checks (ADR-0076), run over every node on the map as written there. */
export function validateRenamedFrom(root: MetaData, registry: TypeRegistry): ParseError[] {
  const errors: ParseError[] = [];
  // An old name may be claimed once: address of the claim -> the first item that claims it.
  const claims = new Map<string, MetaData>();

  const visit = (node: MetaData): void => {
    checkNode(node, root, registry, claims, errors);
    // ADR-0039: own — each node is visited once, where it is declared.
    for (const child of node.ownChildren()) visit(child);
  };
  visit(root);
  return errors;
}

function checkNode(
  node: MetaData,
  root: MetaData,
  registry: TypeRegistry,
  claims: Map<string, MetaData>,
  errors: ParseError[],
): void {
  // ADR-0039: own — see renamedFromEntries.
  const raw = node.ownAttrs().get(ATTR_RENAMED_FROM);
  // A value that is not a map is the attribute-schema pass's error already.
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;

  const fail = (message: string, code: ErrorCode = "ERR_BAD_ATTR_VALUE"): void => {
    errors.push(new ParseError(`${label(node)} attribute '@${ATTR_RENAMED_FROM}' ${message}`, { code, source: node.source }));
  };
  const marked = nameKeys(node, registry);
  const legal = [...(node.name !== "" && node.type !== TYPE_METADATA ? [RENAMED_FROM_KEY_NAME] : []), ...[...marked.keys()].sort()];

  for (const [key, value] of Object.entries(raw as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!legal.includes(key)) {
      fail(`has the key '${key}', which is not a name of this item. Legal keys: ${legal.length > 0 ? legal.join(", ") : "none"}.`);
      continue;
    }
    if (typeof value !== "string" || value.trim() === "") {
      fail(`key '${key}' must be one non-empty string. Write several old names in that string, separated by commas.`);
      continue;
    }
    const isName = key === RENAMED_FROM_KEY_NAME;
    const present = isName ? presentNamePath(node) : presentFullName(node, key);
    const form = isName ? nameForm(node) : marked.get(key)!.form;
    const size = form.split(".").length;
    const oldNames = parseOldNames(value);
    if (oldNames === undefined) {
      fail(`key '${key}' cannot be read: '${value}'. Write each old name as ${form}, separated by commas, with a part that holds a dot or a comma in double quotes.`);
      continue;
    }
    for (const old of oldNames) {
      const written = formatOldName(old);
      const needsPackage = isName && present![0]!.includes(PACKAGE_SEPARATOR) && !old[0]!.includes(PACKAGE_SEPARATOR);
      if (old.length !== size || needsPackage) {
        const full = fullSpelling(old, present, size);
        fail(`key '${key}' must be a full old name, ${form}, but is '${written}'.${full !== undefined ? ` Write '${full}'.` : ""}`);
        continue;
      }
      if (isName) checkOldName(node, root, old, written, claims, fail);
      else checkOldValue(node, key, old, written, present, claims, fail);
    }
  }
}

/** The full name a partial one most likely means: the missing leading parts are the present ones. */
function fullSpelling(old: OldName, present: readonly string[] | undefined, size: number): string | undefined {
  if (present === undefined || present.length !== size || old.length > size) return undefined;
  const parts = [...present.slice(0, size - old.length), ...old];
  if (old.length === size) {
    // Every part is there, so what is missing is the first one's package.
    const first = present[0]!;
    parts[0] = first.slice(0, first.lastIndexOf(PACKAGE_SEPARATOR) + PACKAGE_SEPARATOR.length) + old[0]!;
  }
  return formatOldName(parts);
}

type Fail = (message: string, code?: ErrorCode) => void;

function checkOldName(node: MetaData, root: MetaData, old: OldName, written: string, claims: Map<string, MetaData>, fail: Fail): void {
  const oldName = old[old.length - 1]!;
  let siblings: readonly MetaData[];
  let owner = "";
  if (isTopLevel(node)) {
    // ADR-0039: own — the root extends nothing; these are the declared top-level items.
    siblings = root.ownChildren().filter((c) => c.resolutionKey() === oldName);
  } else {
    const parent = node.parent!;
    if (!allNamePaths(parent).includes(formatOldName(old.slice(0, -1)))) {
      fail(
        `key '${RENAMED_FROM_KEY_NAME}' names '${written}', a member of another item. A renamed member stays in its own object: ` +
          `write '${formatOldName([...presentNamePath(parent), oldName])}'. Moving a member to another object is not a rename.`,
        "ERR_RENAMED_FROM_OTHER_OWNER",
      );
      return;
    }
    owner = formatOldName(presentNamePath(parent));
    // Resolving: an inherited member of that name is in use too.
    siblings = parent.children().filter((c) => c.name === oldName);
  }
  if (siblings.some((c) => c.type === node.type)) {
    fail(`key '${RENAMED_FROM_KEY_NAME}' names '${written}', which is in use now. Remove it from the entry.`, "ERR_RENAMED_FROM_IN_USE");
    return;
  }
  claim(node, `${RENAMED_FROM_KEY_NAME}\n${node.type}\n${owner}\n${oldName}`, RENAMED_FROM_KEY_NAME, written, claims, fail);
}

function checkOldValue(
  node: MetaData,
  key: string,
  old: OldName,
  written: string,
  present: readonly string[] | undefined,
  claims: Map<string, MetaData>,
  fail: Fail,
): void {
  if (present !== undefined && formatOldName(present) === written) {
    fail(`key '${key}' names '${written}', which is this item's present value. Remove it from the entry.`, "ERR_RENAMED_FROM_IN_USE");
    return;
  }
  claim(node, `${key}\n${node.type}\n${written}`, key, written, claims, fail);
}

function claim(node: MetaData, address: string, key: string, written: string, claims: Map<string, MetaData>, fail: Fail): void {
  const first = claims.get(address);
  if (first !== undefined && first !== node) {
    fail(`key '${key}' names '${written}', which ${label(first)} claims too. One item had that name: keep one entry.`, "ERR_RENAMED_FROM_IN_USE");
    return;
  }
  claims.set(address, node);
}

/** Every full name an item has or had, as written text: its own names under each of its owner's. */
function allNamePaths(node: MetaData): string[] {
  const own = oldNamesOf(node, RENAMED_FROM_KEY_NAME).map((n) => n[n.length - 1]!);
  if (isTopLevel(node)) return [node.resolutionKey(), ...own].map((n) => formatOldName([n]));
  return allNamePaths(node.parent!).flatMap((p) => [node.name, ...own].map((n) => `${p}.${formatOldName([n])}`));
}
