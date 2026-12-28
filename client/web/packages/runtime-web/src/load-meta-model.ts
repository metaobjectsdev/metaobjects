// UI-2 — read the `GET /_meta` document into a model buildGrid can walk.
//
// Deliberately NOT the metadata loader: that package's root barrel exports
// MetaDataLoader, which transitively imports `node:url`, so it cannot be bundled
// for a browser (#287). This is a reader over an already-validated, already-
// resolved document — no validation, no registry, no super-resolution.
//
// #287: metamodel VALUES come from the browser-safe constants subpath, never the
// package root — see grid-from-metadata.ts for the full story. The type imports
// below are fine on the root: `import type` is erased at build time.
import {
  TYPE_API, TYPE_APP, TYPE_BINDING, TYPE_FIELD, TYPE_GROUP, TYPE_IDENTITY,
  TYPE_LAYOUT, TYPE_OBJECT, TYPE_OPERATION, TYPE_ORIGIN, TYPE_PLACE,
  TYPE_RELATIONSHIP, TYPE_SOURCE, TYPE_SYSTEM, TYPE_TRANSITION, TYPE_VALIDATOR, TYPE_VIEW,
  ATTR_PREFIX, RESERVED_KEY_ABSTRACT, RESERVED_KEY_CHILDREN, RESERVED_KEY_EXTENDS,
  RESERVED_KEY_IS_ARRAY, RESERVED_KEY_NAME, RESERVED_KEY_PACKAGE, TYPE_SUBTYPE_SEPARATOR,
} from "@metaobjectsdev/metadata/constants";
import type {
  AttrReader, MetaApiRead, MetaAppRead, MetaFieldRead, MetaLayoutRead,
  MetaModelRead, MetaNodeRead, MetaOperationRead, MetaPlaceRead, MetaRead, MetaViewRead,
} from "./meta-read.js";

/** One parsed node: its fused "type.subType" key and its body. */
interface RawNode {
  type: string;
  subType: string;
  body: Record<string, unknown>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A canonical node is a single-key object: { "field.string": { ... } }. */
function readNode(value: unknown): RawNode | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1) return undefined;
  const fused = keys[0]!;
  const body = value[fused];
  if (!isRecord(body)) return undefined;
  const sep = fused.indexOf(TYPE_SUBTYPE_SEPARATOR);
  if (sep < 0) return undefined;
  return { type: fused.slice(0, sep), subType: fused.slice(sep + TYPE_SUBTYPE_SEPARATOR.length), body };
}

function childrenOf(node: RawNode): RawNode[] {
  const raw = node.body[RESERVED_KEY_CHILDREN];
  if (!Array.isArray(raw)) return [];
  const out: RawNode[] = [];
  for (const entry of raw) {
    const child = readNode(entry);
    if (child !== undefined) out.push(child);
  }
  return out;
}

/**
 * Attributes are the `@`-prefixed body keys, read without the prefix.
 *
 * Every OTHER body key — `name`, `package`, `children`, and — the trap — `extends`
 * — is structural and is excluded here by construction (it never starts with
 * `ATTR_PREFIX`), not by naming and skipping it. The effective document still
 * carries `extends`, with the members it once referenced already inlined
 * elsewhere in the body; this reader never follows it, so nothing is resolved
 * and nothing is double-counted.
 */
function attrReaderFor(node: RawNode): AttrReader {
  const attrs = new Map<string, unknown>();
  for (const [key, value] of Object.entries(node.body)) {
    if (key.startsWith(ATTR_PREFIX)) attrs.set(key.slice(ATTR_PREFIX.length), value);
  }
  return (name: string) => attrs.get(name);
}

function nameOf(node: RawNode): string {
  const raw = node.body[RESERVED_KEY_NAME];
  return typeof raw === "string" ? raw : "";
}

/**
 * A node's OWN `package` body key, when present. Objects never inherit a file's
 * default package (only certain root-level fields/validators do — see
 * parser-core.ts), so this is undefined unless the node declared one itself,
 * matching what `MetaData.package` reads server-side.
 */
function packageOf(node: RawNode): string | undefined {
  const raw = node.body[RESERVED_KEY_PACKAGE];
  return typeof raw === "string" ? raw : undefined;
}

function extendsOf(node: RawNode): string | undefined {
  const raw = node.body[RESERVED_KEY_EXTENDS];
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function toNode(node: RawNode): MetaNodeRead {
  const pkg = packageOf(node);
  const ext = extendsOf(node);
  return {
    name: nameOf(node),
    subType: node.subType,
    ...(pkg !== undefined ? { package: pkg } : {}),
    ...(ext !== undefined ? { extends: ext } : {}),
    attr: attrReaderFor(node),
  };
}

function toView(node: RawNode): MetaViewRead {
  const validators = childrenOf(node).filter((c) => c.type === TYPE_VALIDATOR).map(toNode);
  const name = nameOf(node);
  return {
    ...(name !== "" ? { name } : {}),
    subType: node.subType,
    attr: attrReaderFor(node),
    validators: () => validators,
  };
}

function toField(node: RawNode): MetaFieldRead {
  const kids = childrenOf(node);
  const views = kids.filter((c) => c.type === TYPE_VIEW).map(toView);
  const validators = kids.filter((c) => c.type === TYPE_VALIDATOR).map(toNode);
  const origins = kids.filter((c) => c.type === TYPE_ORIGIN).map(toNode);
  const transitions = kids.filter((c) => c.type === TYPE_TRANSITION).map(toNode);
  const ext = extendsOf(node);
  return {
    name: nameOf(node),
    subType: node.subType,
    ...(node.body[RESERVED_KEY_IS_ARRAY] === true ? { isArray: true } : {}),
    ...(ext !== undefined ? { extends: ext } : {}),
    attr: attrReaderFor(node),
    views: () => views,
    validators: () => validators,
    origins: () => origins,
    transitions: () => transitions,
  };
}

function toLayout(node: RawNode): MetaLayoutRead {
  return { name: nameOf(node), subType: node.subType, attr: attrReaderFor(node) };
}

function toObject(node: RawNode): MetaRead {
  const kids = childrenOf(node);
  const fields = kids.filter((c) => c.type === TYPE_FIELD).map(toField);
  const layouts = kids.filter((c) => c.type === TYPE_LAYOUT).map(toLayout);
  const groups = kids.filter((c) => c.type === TYPE_GROUP).map(toNode);
  const identities = kids.filter((c) => c.type === TYPE_IDENTITY).map(toNode);
  const relationships = kids.filter((c) => c.type === TYPE_RELATIONSHIP).map(toNode);
  const validators = kids.filter((c) => c.type === TYPE_VALIDATOR).map(toNode);
  const sources = kids.filter((c) => c.type === TYPE_SOURCE).map(toNode);
  const pkg = packageOf(node);
  const ext = extendsOf(node);
  return {
    name: nameOf(node),
    // Conditional spread, not `package: pkg`: exactOptionalPropertyTypes
    // distinguishes "absent" from "present and undefined", and MetaRead.package
    // is meant to read as absent (not `undefined`-valued) for a node with no
    // own package.
    ...(pkg !== undefined ? { package: pkg } : {}),
    subType: node.subType,
    ...(node.body[RESERVED_KEY_ABSTRACT] === true ? { isAbstract: true } : {}),
    ...(ext !== undefined ? { extends: ext } : {}),
    attr: attrReaderFor(node),
    fields: () => fields,
    layouts: () => layouts,
    groups: () => groups,
    identities: () => identities,
    relationships: () => relationships,
    validators: () => validators,
    sources: () => sources,
  };
}

function toPlace(node: RawNode): MetaPlaceRead {
  const nested = childrenOf(node).filter((c) => c.type === TYPE_PLACE).map(toPlace);
  return { ...toNode(node), places: () => nested };
}

function toOperation(node: RawNode): MetaOperationRead {
  const bindings = childrenOf(node).filter((c) => c.type === TYPE_BINDING).map(toNode);
  return { ...toNode(node), bindings: () => bindings };
}

function toApi(node: RawNode): MetaApiRead {
  const operations = childrenOf(node).filter((c) => c.type === TYPE_OPERATION).map(toOperation);
  return { ...toNode(node), operations: () => operations };
}

function collectApps(root: RawNode): MetaAppRead[] {
  const out: MetaAppRead[] = [];
  const visit = (node: RawNode, system?: string): void => {
    const nextSystem = node.type === TYPE_SYSTEM ? nameOf(node) : system;
    for (const child of childrenOf(node)) {
      if (child.type === TYPE_APP) {
        out.push({ ...toNode(child), ...(nextSystem !== undefined ? { system: nextSystem } : {}) });
      } else if (child.type === TYPE_SYSTEM) {
        visit(child, nameOf(child));
      }
    }
  };
  visit(root);
  return out;
}

/**
 * Read a `GET /_meta` document (effective canonical JSON) into a browser model.
 *
 * Accepts the raw response text or an already-parsed value. The document is
 * assumed valid: the server loaded and validated it, and serving the EFFECTIVE
 * form means every inherited member is already materialized here — so `extends`
 * is deliberately never followed (see attrReaderFor).
 */
export function loadMetaModel(json: string | unknown): MetaModelRead {
  const parsed: unknown = typeof json === "string" ? JSON.parse(json) : json;
  const root = readNode(parsed);
  const kids = root === undefined ? [] : childrenOf(root);
  const objects = kids.filter((c) => c.type === TYPE_OBJECT).map(toObject);
  const places = kids.filter((c) => c.type === TYPE_PLACE).map(toPlace);
  const apis = kids.filter((c) => c.type === TYPE_API).map(toApi);
  const apps = root === undefined ? [] : collectApps(root);
  const pkg = root === undefined ? undefined : packageOf(root);
  const byName = new Map(objects.map((o) => [o.name, o] as const));
  return {
    ...(pkg !== undefined ? { package: pkg } : {}),
    objects: () => objects,
    object: (name: string) => byName.get(name),
    places: () => places,
    apps: () => apps,
    apis: () => apis,
  };
}
