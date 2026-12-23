// A form-hidden field (`view.hidden`) that the generated API still accepts on write.
//
// `view.hidden` is a presentation hint ("not rendered; carried but not shown") — it drops the
// field from the generated form without denying it on the server's write routes. A caller that
// sends the field in a POST or PATCH body can still write it unless the field is also excluded
// from writes (`@formExclude: true`), `@mutability: "readOnly"`, `@autoSet`, auto-generated PK,
// derived (`origin.*`), TPH-pinned, or a credential.
//
// Advisory only (TypeScript-only: `view.hidden` is registered for TypeScript only in
// `spec/metamodel/view.json`): never fails the build, and gated by
// `fixtures/hidden-field-writable-conformance/`.

import {
  VIEW_SUBTYPE_HIDDEN,
  isMetaObject,
  type MetaField,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  VIEW_CONTEXT_FORM,
  flatSurfaceFields,
  hasGeneratedForm,
  insertSchemaFields,
  tphHierarchy,
  updateSchemaFields,
  writeDeniedFieldNames,
} from "@metaobjectsdev/codegen-ts";

/** Advisory code emitted when a `view.hidden` field on a writable entity is still accepted on API write. */
export const WARN_HIDDEN_FIELD_WRITABLE = "WARN_HIDDEN_FIELD_WRITABLE";

export interface WritableHiddenFieldFinding {
  /** The metadata file declaring the entity ("" when the loader recorded none). */
  file: string;
  /** `<entity FQN>.<field name>`. */
  construct: string;
  message: string;
}

export interface WritableHiddenFieldOptions {
  /** Skip an entity by FQN: imported (dependency) metadata is not the adopter's to edit. */
  skip?: (fqn: string) => boolean;
}

/** True when the field's form view is `view.hidden` (ADR-0039 resolving; #356 multi-view context). */
function isHiddenInForm(field: MetaField): boolean {
  const views = field.views();
  if (views.length === 0) return false;
  if (views.length === 1) return views[0]!.subType === VIEW_SUBTYPE_HIDDEN;
  return views.find((v) => v.name === VIEW_CONTEXT_FORM)?.subType === VIEW_SUBTYPE_HIDDEN;
}

/**
 * Every concrete writable entity field declaring `view.hidden` for forms that the generated API
 * still accepts in create or update bodies.
 */
export function scanForWritableHiddenFields(
  root: MetaRoot,
  opts: WritableHiddenFieldOptions = {},
): WritableHiddenFieldFinding[] {
  const out: WritableHiddenFieldFinding[] = [];
  // ADR-0039 sanctioned own-only: root has no super chain, so ownChildren() are its top-level nodes.
  for (const obj of root.ownChildren()) {
    if (!isMetaObject(obj) || obj.isAbstract) continue;
    if (!hasGeneratedForm(obj)) continue;
    const fqn = obj.resolutionKey();
    if (opts.skip?.(fqn) === true) continue;
    const files = "files" in obj.source ? obj.source.files : [];
    // A node a shipped library contributed is the library's design, not the adopter's.
    if (files.some((f) => f.startsWith("library:"))) continue;

    const writeDenied = new Set(writeDeniedFieldNames(obj, tphHierarchy(obj, root)));
    const acceptedOnWrite = new Set<string>();
    for (const sf of [...insertSchemaFields(obj), ...updateSchemaFields(obj)]) {
      if (sf.pinnedLiteral !== undefined || sf.autoSet === true) continue;
      if (!writeDenied.has(sf.name)) acceptedOnWrite.add(sf.name);
    }

    for (const field of flatSurfaceFields(obj)) {
      if (!isHiddenInForm(field)) continue;
      if (!acceptedOnWrite.has(field.name)) continue;
      out.push({
        file: files[0] ?? "",
        construct: `${fqn}.${field.name}`,
        message:
          `${WARN_HIDDEN_FIELD_WRITABLE}: ${fqn}.${field.name} declares view.hidden (not shown in forms) ` +
          `but the generated API still accepts it on write. Add @formExclude: true to strip it on write, ` +
          `@mutability: "readOnly" if only the database writes it, or @autoSet if the server supplies it.`,
      });
    }
  }
  return out;
}
