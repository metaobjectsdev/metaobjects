// Screen-map advisories for `meta verify` (advisory only — never fails the build):
//
//   - WARN_PLACE_UNREACHABLE: a place on the screen map that no arrow reaches from any
//     `app.client @shell` frame. Advisory because a page may be opened only from an
//     external link (such as an email).
//   - WARN_PLACE_NO_COMPONENT: a written `place.page` (not a frame, step, or pure menu
//     section) with no component bound in `defineScreens({ pages })`.
//
// Reuses `screensPlacesModelOf`, `reachablePlaceNames`, `menuSectionPlaceNames` and
// `scanProjectScreensBindings` from `@metaobjectsdev/codegen-ts/engine` — computes nothing
// a second time. Uses the shared warning codes from `@metaobjectsdev/metadata`.

import {
  PLACE_SUBTYPE_PAGE,
  TYPE_OBJECT,
  TYPE_PLACE,
  WARN_PLACE_NO_COMPONENT,
  WARN_PLACE_UNREACHABLE,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  hasScreensPlaces,
  menuSectionPlaceNames,
  reachablePlaceNames,
  scanProjectScreensBindings,
  screensPlacesModelOf,
} from "@metaobjectsdev/codegen-ts/engine";

export { WARN_PLACE_UNREACHABLE, WARN_PLACE_NO_COMPONENT };

export interface ScreenPlaceAdvisoryFinding {
  readonly rule: typeof WARN_PLACE_UNREACHABLE | typeof WARN_PLACE_NO_COMPONENT;
  readonly file: string;
  readonly construct: string;
  readonly message: string;
}

export interface ScreenPlaceAdvisoryOpts {
  /** Imported top-level node predicate or key set (`collection.imported`) to skip. */
  readonly skip?: ((fqn: string) => boolean) | ReadonlySet<string> | undefined;
}

function sourceFileOf(node: MetaData | undefined): string {
  const src = node?.source;
  if (src === undefined) return "metaobjects";
  if ("file" in src && typeof src.file === "string" && src.file.length > 0) return src.file;
  if ("files" in src && Array.isArray(src.files) && typeof src.files[0] === "string") return src.files[0];
  return "metaobjects";
}

function buildNodeLookup(root: MetaRoot): {
  readonly objectsByQualifier: Map<string, MetaData>;
  readonly placesByName: Map<string, MetaData>;
} {
  const objects = root.ownChildren().filter((c) => c.type === TYPE_OBJECT);
  const objCounts = new Map<string, number>();
  for (const o of objects) objCounts.set(o.name, (objCounts.get(o.name) ?? 0) + 1);
  const objectsByQualifier = new Map<string, MetaData>();
  for (const o of objects) {
    const key = (objCounts.get(o.name) ?? 0) > 1 ? o.resolutionKey() : o.name;
    objectsByQualifier.set(key, o);
  }

  const topPlaces = root.ownChildren().filter(
    (c) => c.type === TYPE_PLACE && c.subType === PLACE_SUBTYPE_PAGE,
  );
  const placeCounts = new Map<string, number>();
  for (const p of topPlaces) placeCounts.set(p.name, (placeCounts.get(p.name) ?? 0) + 1);
  const placesByName = new Map<string, MetaData>();
  const visit = (node: MetaData, isTop: boolean): void => {
    const name = isTop && (placeCounts.get(node.name) ?? 0) > 1 ? node.resolutionKey() : node.name;
    if (!placesByName.has(name)) placesByName.set(name, node);
    for (const child of node.ownChildren()) {
      if (child.type === TYPE_PLACE && child.subType === PLACE_SUBTYPE_PAGE) visit(child, false);
    }
  };
  for (const p of topPlaces) visit(p, true);

  return { objectsByQualifier, placesByName };
}

function isSkipped(
  node: MetaData | undefined,
  skip: ((fqn: string) => boolean) | ReadonlySet<string> | undefined,
): boolean {
  if (node === undefined || skip === undefined) return false;
  let top = node;
  while (top.parent !== undefined && top.parent.type !== "metadata") top = top.parent;
  const fqn = top.resolutionKey();
  return typeof skip === "function" ? skip(fqn) : skip.has(fqn);
}

/**
 * Advise on any place on the screen map that no arrow leads to from any `app.client @shell` frame.
 * Inert when the model declares no frames.
 */
export function scanForUnreachablePlaces(
  root: MetaRoot,
  opts: ScreenPlaceAdvisoryOpts = {},
): ScreenPlaceAdvisoryFinding[] {
  if (!hasScreensPlaces(root)) return [];
  const model = screensPlacesModelOf(root);
  if (model.frames.length === 0) return [];

  const reachable = reachablePlaceNames(model);
  const { objectsByQualifier, placesByName } = buildNodeLookup(root);
  const frameList = model.frames.map((f) => f.framePlace).join(", ");
  const out: ScreenPlaceAdvisoryFinding[] = [];

  for (const p of model.places) {
    if (reachable.has(p.name)) continue;
    const node =
      p.object !== null ? objectsByQualifier.get(p.object) : placesByName.get(p.parent ?? p.name);
    if (isSkipped(node, opts.skip)) continue;
    out.push({
      rule: WARN_PLACE_UNREACHABLE,
      file: sourceFileOf(node),
      construct: p.name,
      message:
        `${WARN_PLACE_UNREACHABLE}: place "${p.name}" is not reached by any arrow from a frame ` +
        `(${frameList}). Add it to a menu or an @opens list, or leave it as-is if it is reached ` +
        "only from an outside link (such as an email).",
    });
  }
  return out;
}

/**
 * Advise on any written `place.page` (not a frame, nested step, or pure menu section) that has
 * no component bound in `defineScreens({ pages })` across `projectRoot`.
 */
export function scanForUnboundWrittenPlaces(
  root: MetaRoot,
  projectRoot: string,
  opts: ScreenPlaceAdvisoryOpts = {},
): ScreenPlaceAdvisoryFinding[] {
  if (!hasScreensPlaces(root)) return [];
  const model = screensPlacesModelOf(root);
  const writtenPages = model.places.filter((p) => p.kind === "page" && !p.isFrame);
  if (writtenPages.length === 0) return [];

  const inspected = scanProjectScreensBindings(projectRoot);
  if (inspected.kind === "dynamic") return [];

  const frameSet = new Set(model.frames.map((f) => f.framePlace));
  const menuSections = menuSectionPlaceNames(model);
  const incomingNonFrame = new Set<string>();
  for (const a of model.arrows) {
    if (!frameSet.has(a.from)) incomingNonFrame.add(a.to);
  }

  const { placesByName } = buildNodeLookup(root);
  const out: ScreenPlaceAdvisoryFinding[] = [];
  for (const p of writtenPages) {
    const node = placesByName.get(p.name);
    if (isSkipped(node, opts.skip)) continue;
    const binding = inspected.bindings.get(p.name);
    if (binding?.component !== undefined) continue;
    // A written place in a frame's menu that only opens other places (no steps, not navigated to
    // from outside a frame) acts as a menu section and intentionally has no component.
    if (menuSections.has(p.name) && !incomingNonFrame.has(p.name)) continue;
    out.push({
      rule: WARN_PLACE_NO_COMPONENT,
      file: sourceFileOf(node),
      construct: p.name,
      message:
        `${WARN_PLACE_NO_COMPONENT}: written place "${p.name}" has no component bound in ` +
        `defineScreens({ pages }). Bind a component (e.g. pages: { ${JSON.stringify(p.name)}: MyPage }) ` +
        "or remove the unused place.",
    });
  }
  return out;
}
