// Edits to the Quillhaven estate's files, applied in memory: how a case in cases.json (and in
// setups/cases.json) changes the model. A node is named by its steps from the document root.
import { estateFiles, type EstateFile } from "./estate.js";

/** One node in a file, by the steps from the document root: `type.subType:name`, or
 *  `type.subType#n` for the n-th (from 0) child of that type and subtype (a grant has no name). */
export type NodePath = readonly string[];

export type Change =
  | { readonly op: "set"; readonly file: string; readonly node: NodePath; readonly attr: string; readonly value: unknown }
  | { readonly op: "unset"; readonly file: string; readonly node: NodePath; readonly attr: string }
  | { readonly op: "addChild"; readonly file: string; readonly node: NodePath; readonly child: Record<string, unknown> }
  | { readonly op: "removeNode"; readonly file: string; readonly node: NodePath };

type YamlMap = Record<string, unknown>;

function childrenOf(doc: YamlMap, path: NodePath): { list: unknown[]; body?: YamlMap; at?: number } {
  let list = (doc.metadata as YamlMap).children as unknown[];
  let found: { list: unknown[]; body?: YamlMap; at?: number } = { list };
  for (const step of path) {
    const at = findStep(list, step);
    if (at === -1) throw new Error(`no node at step "${step}" of [${path.join(" / ")}]`);
    const body = Object.values(list[at] as YamlMap)[0] as YamlMap;
    found = { list, body, at };
    list = (body.children as unknown[] | undefined) ?? [];
  }
  return found;
}

/** The index in `list` of the child `step` names, or -1. */
function findStep(list: readonly unknown[], step: string): number {
  const hash = step.indexOf("#");
  if (hash !== -1) {
    const key = step.slice(0, hash);
    let n = Number(step.slice(hash + 1));
    return list.findIndex((item) => Object.keys(item as YamlMap)[0] === key && n-- === 0);
  }
  const colon = step.indexOf(":");
  return list.findIndex((item) => {
    const [key, body] = Object.entries(item as YamlMap)[0]!;
    return key === step.slice(0, colon) && (body as YamlMap).name === step.slice(colon + 1);
  });
}

function nodeAt(doc: YamlMap, path: NodePath): { body: YamlMap; list: unknown[]; at: number } {
  const found = childrenOf(doc, path);
  if (found.body === undefined || found.at === undefined) throw new Error("this change names a node: give at least one step");
  return { body: found.body, list: found.list, at: found.at };
}

function apply(doc: YamlMap, change: Change): void {
  switch (change.op) {
    case "set":
      nodeAt(doc, change.node).body[change.attr] = change.value;
      return;
    case "unset": {
      const { body } = nodeAt(doc, change.node);
      if (!(change.attr in body)) throw new Error(`no "${change.attr}" to unset`);
      delete body[change.attr];
      return;
    }
    case "addChild": {
      if (change.node.length === 0) {
        ((doc.metadata as YamlMap).children as unknown[]).push(change.child);
        return;
      }
      const { body } = nodeAt(doc, change.node);
      body.children = [...((body.children as unknown[] | undefined) ?? []), change.child];
      return;
    }
    case "removeNode": {
      const { list, at } = nodeAt(doc, change.node);
      list.splice(at, 1);
      return;
    }
  }
}

/** The estate's files with `changes` applied; an edited file is given as JSON text, which is YAML. */
export function changed(changes: readonly Change[]): EstateFile[] {
  const files = estateFiles();
  return files.map((f) => {
    const mine = changes.filter((c) => c.file === f.id);
    if (mine.length === 0) return f;
    const doc = Bun.YAML.parse(f.yaml) as YamlMap;
    for (const c of mine) apply(doc, c);
    return { id: f.id, yaml: JSON.stringify(doc, null, 2) + "\n" };
  });
}
