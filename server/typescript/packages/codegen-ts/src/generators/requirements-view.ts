// server/typescript/packages/codegen-ts/src/generators/requirements-view.ts
//
// The projected row the `requirements` docs surface renders from.
//
// Design: docs/superpowers/specs/2026-08-21-requirements-doc-surface-design.md
//
// READ OFF THE DOCS VIEW, NEVER RE-WALKED. The view's `requirements` already hold the
// depth-first order, the dotted address (hierarchy IS nesting) and each `@implementedBy`
// as written and as resolved, through the resolver the requirement gate uses; every port
// builds the same view, so every port's pages start from the same rows.
//
// `notes` IS DELIBERATELY ABSENT FROM THIS TYPE, not merely unread. `documentation.json`
// charters it internal-only, never emitted to a user-facing doc surface, and the
// original ask this design replaced wanted a "stripper" for precisely this. A renderer
// cannot leak a field the projection never carries — which is a stronger guarantee than
// asking every renderer to remember.
//
// The view reads effective attributes (ADR-0039), so a requirement that `extends` an
// abstract parent carries its inherited `@level` / `@status` / statement.

import { buildDocsView } from "@metaobjectsdev/metadata";
import type { MetaData } from "@metaobjectsdev/metadata";
import { requirementRowsFromView } from "./docs-view-pages.js";

/** One requirement, projected for rendering. Ordered depth-first, declaration order. */
export interface RequirementRow {
  /** Dotted child-name path from the root — the same address every other node uses. */
  readonly path: string;
  /** 0 for a root-level requirement. Derived from `path`, so it cannot disagree with it. */
  readonly depth: number;
  /**
   * The entry's LABEL, where the author wrote one. `spec/capability-ledger.md` charters
   * `title` on a requirement by name — "`name` is an identifier, this is what an index
   * shows" — so a surface that projects the address and drops the label renders an index
   * the charter already described differently. The address stays the primary key; this
   * rides beside it, never in place of it.
   */
  readonly title: string | undefined;
  /** "functional" | "architectural" — the check-polarity axis. */
  readonly subType: string;
  /** Undefined on an unlevelled architectural requirement (the flat policy form). */
  readonly level: number | undefined;
  readonly status: string | undefined;
  readonly disposition: string | undefined;
  readonly trackedBy: readonly string[];
  readonly statement: string | undefined;
  readonly counterexample: string | undefined;
  /** Chartered user-facing. `notes` has no counterpart here, by design. */
  readonly description: string | undefined;
  /** `@implementedBy` exactly as authored — provenance a reader can grep for. */
  readonly implementedBy: readonly string[];
  /** DISTINCT `type.subType` concerns among the targets that actually resolved. */
  readonly claimedConcerns: readonly string[];
}

/**
 * Project every `requirement.*` node in the project's ledger — nested ones included — into
 * render-ready rows, read off the docs view (`requirementRowsFromView`), which every port
 * builds alike. `inLedger` is the collection's ledger predicate: a dependency's requirement
 * the project did not inherit is not listed.
 *
 * Returns `[]` for a model declaring no requirements, which is what lets the surface
 * emit NOTHING rather than an empty page, and is in turn what makes turning the surface
 * on by default a no-op for every project without a ledger.
 */
export function requirementRows(
  root: MetaData,
  inLedger?: (fqn: string) => boolean,
): RequirementRow[] {
  return requirementRowsFromView(buildDocsView({ root }), inLedger);
}
