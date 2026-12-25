// The `view.password` → `@secret: true` migration of `meta upgrade` (1.4.0): what both rewriters
// share. A field that a value object carries is reported, never rewritten: a value object is sent
// whole, so `@secret` there stops the generated routes that send it.

import { FIELD_ATTR_DEFAULT } from "./core/field/field-constants.js";
import { OBJECT_SUBTYPE_VALUE } from "./core/object/object-constants.js";
import { VIEW_SUBTYPE_PASSWORD } from "./presentation/view/view-constants.js";
import { TYPE_FIELD, TYPE_OBJECT, TYPE_VIEW } from "./shared/base-types.js";
import {
  PACKAGE_SEPARATOR,
  RESERVED_KEY_CHILDREN,
  RESERVED_KEY_EXTENDS,
  RESERVED_KEY_NAME,
  RESERVED_KEY_PACKAGE,
} from "./shared/structural.js";
import { expandPackageForPath } from "./parser-core.js";

/** Release that introduced `@secret` on `field.*` and began advising `WARN_CREDENTIAL_BY_VIEW`. */
export const VIEW_PASSWORD_SECRET_SINCE = "1.4.0";
export const VIEW_PASSWORD_KEY = `${TYPE_VIEW}.${VIEW_SUBTYPE_PASSWORD}`;

const VALUE_OBJECT_KEY = `${TYPE_OBJECT}.${OBJECT_SUBTYPE_VALUE}`;

/** Something the author must act on that does not stop the model loading, so it never fails the run. */
export interface RewriteNotice {
  /** The declaration, ready to print: `Grant.apiKey`. */
  readonly subject: string;
  readonly why: string;
  readonly line: number;
}

/** One declared object or field: its name (`Account`, `Account.apiKey`), package, what it extends, and what it sets. */
export interface DeclaredNode {
  readonly name: string;
  /** Effective package of this declaration's identity (`""` or omitted for root-level). */
  readonly package?: string;
  /** Effective package for resolving `extends`, when a nested field overrides its owner's package. */
  readonly extendsPackage?: string;
  /** Raw `extends` reference as written, package prefix included. */
  readonly extends?: string;
  readonly isValueObject: boolean;
  readonly isField: boolean;
  /** The `@default` this declaration writes, if it writes one. */
  readonly default?: unknown;
  /** The file holding the declaration, when the caller read more than one. */
  readonly file?: string;
}

/** The object a field is declared in, as a rewriter reads it off the page. */
export interface EnclosingObject {
  readonly typeKey: string;
  readonly name: string;
}

/** Package-qualified key matching the loader's `resolutionKey` (`pkg::name`, or bare `name` at root). */
export function qualifiedDeclarationName(name: string, pkg: string | undefined): string {
  return pkg !== undefined && pkg !== "" ? `${pkg}${PACKAGE_SEPARATOR}${name}` : name;
}

/** `acme::auth::Account.apiKey` → `Account.apiKey`: a match across packages only ever reports more. */
function withoutPackage(ref: string): string {
  const sep = ref.lastIndexOf(PACKAGE_SEPARATOR);
  return sep === -1 ? ref : ref.slice(sep + PACKAGE_SEPARATOR.length);
}

/** Every object and field one parsed document declares. */
export function declaredNodes(tree: unknown): DeclaredNode[] {
  const out: DeclaredNode[] = [];
  const visit = (node: unknown, owner: string | undefined, pkg: string): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, owner, pkg);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (typeof value !== "object" || value === null) continue;
      if (Array.isArray(value)) {
        visit(value, owner, pkg);
        continue;
      }
      const body = value as Record<string, unknown>;
      const rawPkg = body[RESERVED_KEY_PACKAGE];
      const nextPkg = typeof rawPkg === "string" ? expandPackageForPath(pkg, rawPkg) : pkg;
      const name = body[RESERVED_KEY_NAME];
      const isObject = key === TYPE_OBJECT || key.startsWith(`${TYPE_OBJECT}.`);
      const isField = key.startsWith(`${TYPE_FIELD}.`);
      if (typeof name !== "string" || !(isObject || isField)) {
        visit(value, owner, nextPkg);
        continue;
      }
      const full = isObject || owner === undefined ? name : `${owner}.${name}`;
      const ref = body[RESERVED_KEY_EXTENDS];
      const written = body[`@${FIELD_ATTR_DEFAULT}`] ?? body[FIELD_ATTR_DEFAULT];
      const nodePkg = isObject || owner === undefined ? nextPkg : pkg;
      out.push({
        name: full,
        ...(nodePkg !== "" ? { package: nodePkg } : {}),
        ...(owner !== undefined && nextPkg !== pkg ? { extendsPackage: nextPkg } : {}),
        isValueObject: key === VALUE_OBJECT_KEY,
        isField: !isObject,
        ...(typeof ref === "string" ? { extends: ref } : {}),
        ...(!isObject && written !== undefined && written !== null ? { default: written } : {}),
      });
      visit(body[RESERVED_KEY_CHILDREN], isObject ? name : owner, nextPkg);
    }
  };
  visit(tree, undefined, "");
  return out;
}

/**
 * The names of every object and field that a value object is made of, across all of a project's
 * documents: the value objects, and what they and their members reach through `extends`.
 */
export function valueObjectParts(nodes: readonly DeclaredNode[]): ReadonlySet<string> {
  const parts = new Set(nodes.filter((n) => n.isValueObject).map((n) => n.name));
  for (let before = -1; before !== parts.size; ) {
    before = parts.size;
    for (const n of nodes) {
      if (n.extends !== undefined && (parts.has(n.name) || parts.has(ownerOf(n.name)))) {
        parts.add(withoutPackage(n.extends));
      }
    }
  }
  return parts;
}

function ownerOf(name: string): string {
  const dot = name.indexOf(".");
  return dot === -1 ? name : name.slice(0, dot);
}

/** Why `@secret` may not be added to this field, or undefined when it may. */
export function secretNotice(
  field: string,
  owner: EnclosingObject | undefined,
  parts: ReadonlySet<string> | undefined,
): Omit<RewriteNotice, "line"> | undefined {
  const subject = owner === undefined ? field : `${owner.name}.${field}`;
  const fix = "Move the secret to the entity, as a field of its own, and mark it @secret: true.";
  if (owner?.typeKey === VALUE_OBJECT_KEY) {
    return { subject, why: `view.password does not hide this value: a value object is sent whole. ${fix}` };
  }
  if (parts?.has(subject) || (owner !== undefined && parts?.has(owner.name))) {
    return { subject, why: `a value object takes this field through extends, and a value object is sent whole. ${fix}` };
  }
  return undefined;
}
