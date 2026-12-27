// Pure, deterministic, zero-dependency SVG screen-map layout and renderer.
//
// Browser-safe (zero Node imports) so the exact same renderer powers:
//   - `screenMapFile()` in `@metaobjectsdev/codegen-ts` (`screen-map.svg`)
//   - the Screens page (`screens.html`) in `@metaobjectsdev/docs-site` (both static export and browser app)
//
// Visual contract:
//   - one box per place
//   - hand pages (written `place.page`) clearly marked; shell frames marked as frames
//   - nested steps drawn INSIDE their parent page box
//   - free arrows drawn grey; written (`@opens` / group button) arrows drawn colored
//   - byte-stable: the same inputs always produce the exact same bytes

import type { ScreenArrow, ScreenArrowKind, ScreenPlaceKind } from "@metaobjectsdev/metadata";

/** Above this many places, the Screens page opens on one frame or one object by default. */
export const SCREEN_MAP_LARGE_THRESHOLD = 60;

/** One place box on the screen-map SVG. */
export interface ScreenMapSvgPlace {
  readonly name: string;
  readonly label: string;
  readonly kind: ScreenPlaceKind;
  readonly isFrame: boolean;
  readonly parent: string | null;
  readonly object: string | null;
  readonly group: string | null;
  readonly reachable: boolean;
  readonly address?: string | null;
  readonly component?: string | null;
}

/** One directed arrow on the screen-map SVG. */
export type ScreenMapSvgArrow = ScreenArrow;

/** One frame and the places reachable from it. */
export interface ScreenMapScopeEntry {
  readonly id: string;
  readonly kind: "frame" | "object";
  readonly name: string;
  readonly label: string;
  readonly places: readonly string[];
}

/** Full data payload shared by the Screens page and `renderScreenMapSvg()`. */
export interface ExplorerScreenPlace extends ScreenMapSvgPlace {
  /** DocsView node id of the owning object or written place, for linking to its model page. */
  readonly nodeId: string | null;
  readonly whoMayOpen: string;
  readonly arrowsIn: readonly { readonly from: string; readonly kind: ScreenArrowKind }[];
  readonly arrowsOut: readonly { readonly to: string; readonly kind: ScreenArrowKind }[];
}

export interface ExplorerScreensData {
  readonly places: readonly ExplorerScreenPlace[];
  readonly arrows: readonly ScreenMapSvgArrow[];
  readonly frames: readonly ScreenMapScopeEntry[];
  readonly objects: readonly ScreenMapScopeEntry[];
  readonly largeThreshold: number;
}

export interface ScreenMapSvgOptions {
  readonly title?: string;
  readonly showLegend?: boolean;
  readonly ariaLabel?: string;
}

// ─── Constants for deterministic geometry ────────────────────────────────────────────────────

const OUTER_PAD = 24;
const LEGEND_HEIGHT = 38;
const TIER_GAP_Y = 58;
const ROW_GAP_Y = 36;
const ITEM_GAP_X = 36;
const TARGET_ROW_WIDTH = 1040;

const BOX_MIN_W = 148;
const BOX_MAX_W = 224;
const BOX_H = 50;
const STEP_MIN_W = 132;
const STEP_MAX_W = 188;
const STEP_H = 44;
const STEP_GAP_X = 32;
const STEP_GAP_Y = 24;
const STEP_MAX_COLS = 4;
const PAGE_HEADER_H = 42;
const PAGE_INNER_PAD_X = 18;
const PAGE_INNER_PAD_BOTTOM = 18;

const CLUSTER_HEADER_H = 30;
const CLUSTER_PAD_X = 16;
const CLUSTER_PAD_BOTTOM = 16;
const CLUSTER_CELL_GAP_X = 34;
const CLUSTER_CELL_GAP_Y = 30;
const CLUSTER_GAP_X = 44;
const CLUSTER_GAP_Y = 48;

const DERIVED_ORDER: Readonly<Record<string, number>> = {
  list: 0,
  view: 1,
  create: 2,
  update: 3,
};

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PlacedBox {
  readonly place: ScreenMapSvgPlace;
  readonly rect: Rect;
  readonly isContainer: boolean;
}

interface ClusterBox {
  readonly objectName: string;
  readonly rect: Rect;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────────────────────

function escXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cmpOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

function measureBoxWidth(label: string, subtitle: string, badge: string, minW: number, maxW: number): number {
  const topWidth = label.length * 7.6 + badge.length * 6.2 + 38;
  const subWidth = subtitle.length * 6.5 + 24;
  const raw = Math.ceil(Math.max(topWidth, subWidth));
  return Math.min(maxW, Math.max(minW, raw));
}

function badgeLabelOf(p: ScreenMapSvgPlace): string {
  if (p.isFrame) return "frame";
  if (p.kind === "page") return "hand page";
  return p.kind;
}

function subtitleOf(p: ScreenMapSvgPlace): string {
  if (p.kind === "page" || p.kind === "step") {
    return p.component ? `${p.name} · ${p.component}` : p.name;
  }
  return p.name;
}

/** Order steps of a page starting from the first-step free arrow, then following written step arrows. */
function orderSteps(
  parentName: string,
  steps: readonly ScreenMapSvgPlace[],
  arrows: readonly ScreenMapSvgArrow[],
): ScreenMapSvgPlace[] {
  const byName = new Map(steps.map((s) => [s.name, s]));
  const ordered: ScreenMapSvgPlace[] = [];
  const seen = new Set<string>();

  const firstFree = arrows.find(
    (a) => a.from === parentName && a.kind === "free" && byName.has(a.to),
  );
  const queue: string[] = [];
  if (firstFree !== undefined) queue.push(firstFree.to);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (seen.has(cur)) continue;
    const step = byName.get(cur);
    if (step === undefined) continue;
    seen.add(cur);
    ordered.push(step);
    const nexts = arrows
      .filter((a) => a.from === cur && byName.has(a.to) && !seen.has(a.to))
      .map((a) => a.to)
      .sort(cmpOrdinal);
    for (const n of nexts) queue.push(n);
  }

  for (const s of [...steps].sort((a, b) => cmpOrdinal(a.name, b.name))) {
    if (!seen.has(s.name)) ordered.push(s);
  }
  return ordered;
}

/** BFS distances from all frame places so nearer places sit higher in the diagram. */
function bfsDepths(
  places: readonly ScreenMapSvgPlace[],
  arrows: readonly ScreenMapSvgArrow[],
): Map<string, number> {
  const frames = places.filter((p) => p.isFrame).map((p) => p.name).sort(cmpOrdinal);
  const depth = new Map<string, number>();
  if (frames.length === 0) return depth;

  const outgoing = new Map<string, string[]>();
  for (const a of arrows) {
    const list = outgoing.get(a.from);
    if (list === undefined) outgoing.set(a.from, [a.to]);
    else list.push(a.to);
  }
  for (const list of outgoing.values()) list.sort(cmpOrdinal);

  const queue: string[] = [];
  for (const f of frames) {
    depth.set(f, 0);
    queue.push(f);
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = depth.get(cur)!;
    for (const next of outgoing.get(cur) ?? []) {
      if (!depth.has(next)) {
        depth.set(next, d + 1);
        queue.push(next);
      }
    }
  }
  return depth;
}

interface PageLayoutItem {
  readonly place: ScreenMapSvgPlace;
  readonly steps: readonly ScreenMapSvgPlace[];
  readonly w: number;
  readonly h: number;
  readonly stepRelRects: readonly { readonly place: ScreenMapSvgPlace; readonly rect: Rect }[];
}

function measurePageItem(
  page: ScreenMapSvgPlace,
  steps: readonly ScreenMapSvgPlace[],
  arrows: readonly ScreenMapSvgArrow[],
): PageLayoutItem {
  const badge = badgeLabelOf(page);
  const sub = subtitleOf(page);
  const headerMinW = measureBoxWidth(page.label, sub, badge, BOX_MIN_W, BOX_MAX_W);
  if (steps.length === 0) {
    return { place: page, steps: [], w: headerMinW, h: BOX_H, stepRelRects: [] };
  }

  const ordered = orderSteps(page.name, steps, arrows);
  const cols = Math.min(STEP_MAX_COLS, ordered.length);
  const stepWidths = ordered.map((s) =>
    measureBoxWidth(s.label, s.name, "step", STEP_MIN_W, STEP_MAX_W),
  );
  const colWidths: number[] = Array.from({ length: cols }, () => 0);
  ordered.forEach((_, idx) => {
    const col = idx % cols;
    colWidths[col] = Math.max(colWidths[col]!, stepWidths[idx]!);
  });

  const rows = Math.ceil(ordered.length / cols);
  const innerW = colWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, cols - 1) * STEP_GAP_X;
  const totalW = Math.max(headerMinW, innerW + PAGE_INNER_PAD_X * 2);
  const totalH = PAGE_HEADER_H + rows * STEP_H + Math.max(0, rows - 1) * STEP_GAP_Y + PAGE_INNER_PAD_BOTTOM;

  const stepRelRects: { place: ScreenMapSvgPlace; rect: Rect }[] = [];
  ordered.forEach((step, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    let sx = PAGE_INNER_PAD_X;
    for (let c = 0; c < col; c += 1) sx += colWidths[c]! + STEP_GAP_X;
    const sy = PAGE_HEADER_H + row * (STEP_H + STEP_GAP_Y);
    stepRelRects.push({
      place: step,
      rect: { x: sx, y: sy, w: colWidths[col]!, h: STEP_H },
    });
  });

  return { place: page, steps: ordered, w: totalW, h: totalH, stepRelRects };
}

interface ClusterLayoutItem {
  readonly objectName: string;
  readonly w: number;
  readonly h: number;
  readonly cells: readonly { readonly place: ScreenMapSvgPlace; readonly rect: Rect }[];
}

function measureClusterItem(objectName: string, members: readonly ScreenMapSvgPlace[]): ClusterLayoutItem {
  const sorted = [...members].sort((a, b) => {
    const ka = DERIVED_ORDER[a.group ?? ""] ?? 10;
    const kb = DERIVED_ORDER[b.group ?? ""] ?? 10;
    if (ka !== kb) return ka - kb;
    return cmpOrdinal(a.name, b.name);
  });

  // 2 columns: [list, view], [create, update], then extra groups 2 per row.
  const cols = Math.min(2, sorted.length);
  const widths = sorted.map((p) =>
    measureBoxWidth(p.label, p.name, p.kind, BOX_MIN_W, BOX_MAX_W),
  );
  const colW = Array.from({ length: cols }, () => BOX_MIN_W);
  sorted.forEach((_, idx) => {
    const col = idx % cols;
    colW[col] = Math.max(colW[col]!, widths[idx]!);
  });

  const rows = Math.ceil(sorted.length / cols);
  const innerW = colW.reduce((s, w) => s + w, 0) + Math.max(0, cols - 1) * CLUSTER_CELL_GAP_X;
  const titleMinW = objectName.length * 7.8 + 40;
  const totalW = Math.max(titleMinW, innerW + CLUSTER_PAD_X * 2);
  const totalH =
    CLUSTER_HEADER_H + rows * BOX_H + Math.max(0, rows - 1) * CLUSTER_CELL_GAP_Y + CLUSTER_PAD_BOTTOM;

  const cells: { place: ScreenMapSvgPlace; rect: Rect }[] = [];
  sorted.forEach((p, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    let cx = CLUSTER_PAD_X;
    for (let c = 0; c < col; c += 1) cx += colW[c]! + CLUSTER_CELL_GAP_X;
    const cy = CLUSTER_HEADER_H + row * (BOX_H + CLUSTER_CELL_GAP_Y);
    cells.push({ place: p, rect: { x: cx, y: cy, w: colW[col]!, h: BOX_H } });
  });

  return { objectName, w: totalW, h: totalH, cells };
}

/** Pack variable-width items into balanced horizontal rows up to `maxRowWidth`. */
function packRows<T extends { readonly w: number; readonly h: number }>(
  items: readonly T[],
  gapX: number,
  maxRowWidth: number,
): T[][] {
  const rows: T[][] = [];
  let current: T[] = [];
  let curW = 0;
  for (const item of items) {
    const addW = current.length === 0 ? item.w : gapX + item.w;
    if (current.length > 0 && curW + addW > maxRowWidth) {
      rows.push(current);
      current = [item];
      curW = item.w;
    } else {
      current.push(item);
      curW += addW;
    }
  }
  if (current.length > 0) rows.push(current);
  return rows;
}

// ─── Arrow geometry ──────────────────────────────────────────────────────────────────────────

interface Point {
  readonly x: number;
  readonly y: number;
}

function centerOf(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

type Side = "top" | "bottom" | "left" | "right";

function chooseSides(from: Rect, to: Rect, sameParent: boolean): { src: Side; dst: Side } {
  const fc = centerOf(from);
  const tc = centerOf(to);
  const dx = tc.x - fc.x;
  const dy = tc.y - fc.y;
  if (sameParent) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      return dx >= 0 ? { src: "right", dst: "left" } : { src: "left", dst: "right" };
    }
    return dy >= 0 ? { src: "bottom", dst: "top" } : { src: "top", dst: "bottom" };
  }
  // Prefer vertical flow between tiers when separated vertically.
  if (to.y >= from.y + from.h - 4) return { src: "bottom", dst: "top" };
  if (from.y >= to.y + to.h - 4) return { src: "top", dst: "bottom" };
  return dx >= 0 ? { src: "right", dst: "left" } : { src: "left", dst: "right" };
}

function anchorPoint(r: Rect, side: Side, t: number): Point {
  // Keep anchors safely within [18%, 82%] of edge length so arrows avoid rounded corners.
  const frac = 0.18 + 0.64 * t;
  switch (side) {
    case "top":
      return { x: r.x + r.w * frac, y: r.y };
    case "bottom":
      return { x: r.x + r.w * frac, y: r.y + r.h };
    case "left":
      return { x: r.x, y: r.y + r.h * frac };
    case "right":
      return { x: r.x + r.w, y: r.y + r.h * frac };
  }
}

function arrowPathD(
  p1: Point,
  srcSide: Side,
  p2: Point,
  dstSide: Side,
  pairOffset: number,
  isFirstStep: boolean,
): string {
  if (isFirstStep) {
    // Straight downward connector from parent page header bar to its first step.
    const midY = (p1.y + p2.y) / 2;
    return `M ${round1(p1.x)} ${round1(p1.y)} C ${round1(p1.x)} ${round1(midY)}, ${round1(p2.x)} ${round1(midY)}, ${round1(p2.x)} ${round1(p2.y)}`;
  }

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const dist = Math.hypot(dx, dy);
  const pull = Math.min(84, Math.max(22, dist * 0.36));

  let c1x = p1.x;
  let c1y = p1.y;
  let c2x = p2.x;
  let c2y = p2.y;

  if (srcSide === "bottom") c1y += pull;
  else if (srcSide === "top") c1y -= pull;
  else if (srcSide === "right") c1x += pull;
  else c1x -= pull;

  if (dstSide === "top") c2y -= pull;
  else if (dstSide === "bottom") c2y += pull;
  else if (dstSide === "left") c2x -= pull;
  else c2x += pull;

  // Apply gentle perpendicular separation for reciprocal pairs (A->B and B->A).
  if (pairOffset !== 0 && dist > 1) {
    const nx = (-dy / dist) * pairOffset;
    const ny = (dx / dist) * pairOffset;
    c1x += nx;
    c1y += ny;
    c2x += nx;
    c2y += ny;
  }

  return `M ${round1(p1.x)} ${round1(p1.y)} C ${round1(c1x)} ${round1(c1y)}, ${round1(c2x)} ${round1(c2y)}, ${round1(p2.x)} ${round1(p2.y)}`;
}

// ─── SVG Stylesheet (light + dark, standalone & inline) ──────────────────────────────────────

const SVG_STYLE = `
.sm-svg {
  --sm-bg: #f8fafc;
  --sm-cluster-bg: #f1f5f9;
  --sm-cluster-border: #cbd5e1;
  --sm-cluster-title: #475569;
  --sm-derived-bg: #ffffff;
  --sm-derived-border: #94a3b8;
  --sm-hand-bg: #eff6ff;
  --sm-hand-border: #2563eb;
  --sm-frame-bg: #e0e7ff;
  --sm-frame-border: #3730a3;
  --sm-step-bg: #ffffff;
  --sm-step-border: #3b82f6;
  --sm-warn-border: #b45309;
  --sm-ink: #0f172a;
  --sm-muted: #475569;
  --sm-badge-bg: #e2e8f0;
  --sm-badge-ink: #334155;
  --sm-hand-badge-bg: #dbeafe;
  --sm-hand-badge-ink: #1d4ed8;
  --sm-frame-badge-bg: #c7d2fe;
  --sm-frame-badge-ink: #312e81;
  --sm-free: #8892a4;
  --sm-written: #2563eb;
  font-family: "Hanken Grotesk", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .sm-svg,
  svg.sm-svg {
    --sm-bg: #0f172a;
    --sm-cluster-bg: #162036;
    --sm-cluster-border: #334155;
    --sm-cluster-title: #cbd5e1;
    --sm-derived-bg: #1e293b;
    --sm-derived-border: #475569;
    --sm-hand-bg: #172554;
    --sm-hand-border: #60a5fa;
    --sm-frame-bg: #1e1b4b;
    --sm-frame-border: #818cf8;
    --sm-step-bg: #0f172a;
    --sm-step-border: #60a5fa;
    --sm-warn-border: #f59e0b;
    --sm-ink: #f1f5f9;
    --sm-muted: #94a3b8;
    --sm-badge-bg: #334155;
    --sm-badge-ink: #e2e8f0;
    --sm-hand-badge-bg: #1e3a8a;
    --sm-hand-badge-ink: #bfdbfe;
    --sm-frame-badge-bg: #312e81;
    --sm-frame-badge-ink: #e0e7ff;
    --sm-free: #64748b;
    --sm-written: #60a5fa;
  }
}
:root[data-theme="light"] .sm-svg {
  --sm-bg: #f8fafc;
  --sm-cluster-bg: #f1f5f9;
  --sm-cluster-border: #cbd5e1;
  --sm-cluster-title: #475569;
  --sm-derived-bg: #ffffff;
  --sm-derived-border: #94a3b8;
  --sm-hand-bg: #eff6ff;
  --sm-hand-border: #2563eb;
  --sm-frame-bg: #e0e7ff;
  --sm-frame-border: #3730a3;
  --sm-step-bg: #ffffff;
  --sm-step-border: #3b82f6;
  --sm-warn-border: #b45309;
  --sm-ink: #0f172a;
  --sm-muted: #475569;
  --sm-badge-bg: #e2e8f0;
  --sm-badge-ink: #334155;
  --sm-hand-badge-bg: #dbeafe;
  --sm-hand-badge-ink: #1d4ed8;
  --sm-frame-badge-bg: #c7d2fe;
  --sm-frame-badge-ink: #312e81;
  --sm-free: #8892a4;
  --sm-written: #2563eb;
}
:root[data-theme="dark"] .sm-svg {
  --sm-bg: #0f172a;
  --sm-cluster-bg: #162036;
  --sm-cluster-border: #334155;
  --sm-cluster-title: #cbd5e1;
  --sm-derived-bg: #1e293b;
  --sm-derived-border: #475569;
  --sm-hand-bg: #172554;
  --sm-hand-border: #60a5fa;
  --sm-frame-bg: #1e1b4b;
  --sm-frame-border: #818cf8;
  --sm-step-bg: #0f172a;
  --sm-step-border: #60a5fa;
  --sm-warn-border: #f59e0b;
  --sm-ink: #f1f5f9;
  --sm-muted: #94a3b8;
  --sm-badge-bg: #334155;
  --sm-badge-ink: #e2e8f0;
  --sm-hand-badge-bg: #1e3a8a;
  --sm-hand-badge-ink: #bfdbfe;
  --sm-frame-badge-bg: #312e81;
  --sm-frame-badge-ink: #e0e7ff;
  --sm-free: #64748b;
  --sm-written: #60a5fa;
}
.sm-bg { fill: var(--sm-bg); }
.sm-cluster { fill: var(--sm-cluster-bg); stroke: var(--sm-cluster-border); stroke-width: 1; stroke-dasharray: 4 3; }
.sm-cluster-title { fill: var(--sm-cluster-title); font-size: 12px; font-weight: 700; }
.sm-box { stroke-width: 1.4; }
.sm-box-derived { fill: var(--sm-derived-bg); stroke: var(--sm-derived-border); }
.sm-box-hand { fill: var(--sm-hand-bg); stroke: var(--sm-hand-border); stroke-width: 2; }
.sm-box-frame { fill: var(--sm-frame-bg); stroke: var(--sm-frame-border); stroke-width: 2.2; }
.sm-box-step { fill: var(--sm-step-bg); stroke: var(--sm-step-border); stroke-width: 1.5; }
.sm-box-unreachable { stroke: var(--sm-warn-border); stroke-dasharray: 5 3; }
.sm-label { fill: var(--sm-ink); font-size: 13px; font-weight: 700; }
.sm-sub { fill: var(--sm-muted); font-size: 11px; font-family: "Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace; }
.sm-badge-rect { fill: var(--sm-badge-bg); }
.sm-badge-text { fill: var(--sm-badge-ink); font-size: 10px; font-weight: 600; }
.sm-badge-hand .sm-badge-rect { fill: var(--sm-hand-badge-bg); }
.sm-badge-hand .sm-badge-text { fill: var(--sm-hand-badge-ink); }
.sm-badge-frame .sm-badge-rect { fill: var(--sm-frame-badge-bg); }
.sm-badge-frame .sm-badge-text { fill: var(--sm-frame-badge-ink); }
.sm-arrow { fill: none; stroke-linecap: round; stroke-linejoin: round; }
.sm-arrow-free { stroke: var(--sm-free); stroke-width: 1.3; opacity: 0.78; }
.sm-arrow-written { stroke: var(--sm-written); stroke-width: 2; opacity: 0.95; }
.sm-legend-text { fill: var(--sm-muted); font-size: 11px; font-weight: 500; }
.sm-title { fill: var(--sm-ink); font-size: 14px; font-weight: 700; }
`.trim();

// ─── Public renderer ─────────────────────────────────────────────────────────────────────────

/**
 * Walk `parent` pointers to the top-level ancestor in `placeByName` (the owning `page`, or the
 * highest present `step` when its container page is absent). Guards against cycles.
 */
function topAncestorOf(
  place: ScreenMapSvgPlace,
  placeByName: ReadonlyMap<string, ScreenMapSvgPlace>,
): string | null {
  let cur = place.parent;
  let top: string | null = null;
  const seen = new Set<string>([place.name]);
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const parentPlace = placeByName.get(cur);
    if (parentPlace === undefined) break;
    top = parentPlace.name;
    if (parentPlace.kind !== "step") break;
    cur = parentPlace.parent;
  }
  return top;
}

/**
 * Filter `places` and `arrows` to a single scope (`""` for all, `"frame:<name>"`, or `"object:<name>"`).
 * For an object scope, includes the object's derived places plus directly adjacent places (1-hop) so
 * incoming and outgoing arrows remain visible in context.
 */
export function filterScreenMapScope(
  data: Pick<ExplorerScreensData, "places" | "arrows" | "frames" | "objects">,
  scope: string,
): { readonly places: readonly ScreenMapSvgPlace[]; readonly arrows: readonly ScreenMapSvgArrow[] } {
  if (scope === "") {
    return { places: data.places, arrows: data.arrows };
  }
  const keep = new Set<string>();
  const placeByName = new Map(data.places.map((p) => [p.name, p]));
  if (scope.startsWith("frame:")) {
    const name = scope.slice("frame:".length);
    const frame = data.frames.find((f) => f.name === name);
    if (frame !== undefined) {
      for (const p of frame.places) keep.add(p);
    }
  } else if (scope.startsWith("object:")) {
    const name = scope.slice("object:".length);
    const obj = data.objects.find((o) => o.name === name);
    if (obj !== undefined) {
      for (const p of obj.places) keep.add(p);
      // Include 1-hop neighbors so arrows into and out of this object's screens stay visible.
      const own = new Set(obj.places);
      for (const a of data.arrows) {
        if (own.has(a.from)) keep.add(a.to);
        if (own.has(a.to)) keep.add(a.from);
      }
      // If a neighbor is a nested step (at any depth), include its ancestor chain up to the container page.
      for (const pName of [...keep]) {
        let cur = placeByName.get(pName)?.parent ?? null;
        const seen = new Set<string>([pName]);
        while (cur !== null && !seen.has(cur)) {
          seen.add(cur);
          keep.add(cur);
          cur = placeByName.get(cur)?.parent ?? null;
        }
      }
    }
  }

  const places = data.places.filter((p) => keep.has(p.name));
  const arrows = data.arrows.filter((a) => keep.has(a.from) && keep.has(a.to));
  return { places, arrows };
}

/**
 * Choose the initial scope for the Screens page:
 *   - `""` (all screens) when `places.length <= SCREEN_MAP_LARGE_THRESHOLD` (60)
 *   - otherwise the first frame whose reachable set fits within the threshold, else the first frame,
 *     else the first object.
 */
export function defaultScreenMapScope(
  data: Pick<ExplorerScreensData, "places" | "frames" | "objects" | "largeThreshold">,
): string {
  const limit = data.largeThreshold || SCREEN_MAP_LARGE_THRESHOLD;
  if (data.places.length <= limit) return "";
  const smallFrame = data.frames.find((f) => f.places.length <= limit);
  if (smallFrame !== undefined) return smallFrame.id;
  if (data.frames.length > 0) return data.frames[0]!.id;
  if (data.objects.length > 0) return data.objects[0]!.id;
  return "";
}

/** Render a complete, standalone, byte-stable SVG screen map from `places` and `arrows`. */
export function renderScreenMapSvg(
  places: readonly ScreenMapSvgPlace[],
  arrows: readonly ScreenMapSvgArrow[],
  opts: ScreenMapSvgOptions = {},
): string {
  const showLegend = opts.showLegend ?? true;
  const ariaLabel = opts.ariaLabel ?? "Screen map";
  if (places.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" class="sm-svg" viewBox="0 0 360 80" width="360" height="80" role="img" aria-label="${escXml(ariaLabel)}"><style>${SVG_STYLE}</style><rect class="sm-bg" x="0" y="0" width="360" height="80" rx="8"/><text class="sm-sub" x="24" y="45">No screen places declared.</text></svg>\n`;
  }

  const sortedPlaces = [...places].sort((a, b) => cmpOrdinal(a.name, b.name));
  const sortedArrows = [...arrows].sort(
    (a, b) => cmpOrdinal(a.from, b.from) || cmpOrdinal(a.to, b.to) || cmpOrdinal(a.kind, b.kind),
  );
  const placeByName = new Map(sortedPlaces.map((p) => [p.name, p]));
  const depths = bfsDepths(sortedPlaces, sortedArrows);
  const depthOf = (name: string): number => depths.get(name) ?? 9999;

  // Group every step (including steps nested inside other steps) under its top-level container.
  const stepsByParent = new Map<string, ScreenMapSvgPlace[]>();
  const stepTopContainer = new Map<string, string>();
  const orphanSteps: ScreenMapSvgPlace[] = [];
  for (const p of sortedPlaces) {
    if (p.kind !== "step") continue;
    const ancestor = topAncestorOf(p, placeByName);
    if (ancestor !== null) {
      stepTopContainer.set(p.name, ancestor);
      const list = stepsByParent.get(ancestor) ?? [];
      list.push(p);
      stepsByParent.set(ancestor, list);
    } else {
      orphanSteps.push(p);
    }
  }

  // Partition top-level items into three visual tiers: frames, hand pages, object clusters.
  const frames = sortedPlaces
    .filter((p) => p.kind === "page" && p.isFrame)
    .sort((a, b) => cmpOrdinal(a.name, b.name))
    .map((p) => measurePageItem(p, stepsByParent.get(p.name) ?? [], sortedArrows));

  const handPages = [
    ...sortedPlaces.filter((p) => p.kind === "page" && !p.isFrame),
    ...orphanSteps,
  ]
    .sort((a, b) => depthOf(a.name) - depthOf(b.name) || cmpOrdinal(a.name, b.name))
    .map((p) => measurePageItem(p, stepsByParent.get(p.name) ?? [], sortedArrows));

  const derivedByObject = new Map<string, ScreenMapSvgPlace[]>();
  for (const p of sortedPlaces) {
    if (p.object === null) continue;
    const list = derivedByObject.get(p.object) ?? [];
    list.push(p);
    derivedByObject.set(p.object, list);
  }
  const clusters = [...derivedByObject.entries()]
    .map(([objectName, members]) => {
      const minDepth = Math.min(...members.map((m) => depthOf(m.name)));
      return { minDepth, item: measureClusterItem(objectName, members) };
    })
    .sort((a, b) => a.minDepth - b.minDepth || cmpOrdinal(a.item.objectName, b.item.objectName))
    .map((x) => x.item);

  // Pack rows per tier.
  const frameRows = packRows(frames, ITEM_GAP_X, TARGET_ROW_WIDTH);
  const pageRows = packRows(handPages, ITEM_GAP_X, TARGET_ROW_WIDTH);
  const clusterRows = packRows(clusters, CLUSTER_GAP_X, TARGET_ROW_WIDTH);

  const rowWidth = <T extends { readonly w: number }>(row: readonly T[], gap: number): number =>
    row.reduce((s, item) => s + item.w, 0) + Math.max(0, row.length - 1) * gap;

  const maxContentW = Math.max(
    showLegend ? 680 : 320,
    ...frameRows.map((r) => rowWidth(r, ITEM_GAP_X)),
    ...pageRows.map((r) => rowWidth(r, ITEM_GAP_X)),
    ...clusterRows.map((r) => rowWidth(r, CLUSTER_GAP_X)),
  );
  const canvasW = Math.ceil(maxContentW + OUTER_PAD * 2);

  // Place boxes top-to-bottom, centering each row inside `canvasW`.
  const placed = new Map<string, PlacedBox>();
  const placedClusters: ClusterBox[] = [];
  let cursorY = OUTER_PAD + (showLegend ? LEGEND_HEIGHT : 0) + (opts.title ? 24 : 0);

  const placePageRows = (rows: readonly PageLayoutItem[][]): void => {
    for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
      const row = rows[rIdx]!;
      const rw = rowWidth(row, ITEM_GAP_X);
      let x = (canvasW - rw) / 2;
      let maxH = 0;
      for (const item of row) {
        const rect: Rect = { x, y: cursorY, w: item.w, h: item.h };
        placed.set(item.place.name, {
          place: item.place,
          rect,
          isContainer: item.stepRelRects.length > 0,
        });
        for (const s of item.stepRelRects) {
          placed.set(s.place.name, {
            place: s.place,
            rect: { x: x + s.rect.x, y: cursorY + s.rect.y, w: s.rect.w, h: s.rect.h },
            isContainer: false,
          });
        }
        x += item.w + ITEM_GAP_X;
        maxH = Math.max(maxH, item.h);
      }
      cursorY += maxH + (rIdx + 1 < rows.length ? ROW_GAP_Y : 0);
    }
  };

  if (frameRows.length > 0) {
    placePageRows(frameRows);
    if (pageRows.length > 0 || clusterRows.length > 0) cursorY += TIER_GAP_Y;
  }
  if (pageRows.length > 0) {
    placePageRows(pageRows);
    if (clusterRows.length > 0) cursorY += TIER_GAP_Y;
  }
  if (clusterRows.length > 0) {
    for (let rIdx = 0; rIdx < clusterRows.length; rIdx += 1) {
      const row = clusterRows[rIdx]!;
      const rw = rowWidth(row, CLUSTER_GAP_X);
      let x = (canvasW - rw) / 2;
      let maxH = 0;
      for (const item of row) {
        placedClusters.push({
          objectName: item.objectName,
          rect: { x, y: cursorY, w: item.w, h: item.h },
        });
        for (const c of item.cells) {
          placed.set(c.place.name, {
            place: c.place,
            rect: { x: x + c.rect.x, y: cursorY + c.rect.y, w: c.rect.w, h: c.rect.h },
            isContainer: false,
          });
        }
        x += item.w + CLUSTER_GAP_X;
        maxH = Math.max(maxH, item.h);
      }
      cursorY += maxH + (rIdx + 1 < clusterRows.length ? CLUSTER_GAP_Y : 0);
    }
  }

  const canvasH = Math.ceil(cursorY + OUTER_PAD);

  // Pre-compute arrow endpoints and distribute ports per (box, side) so lines never stack.
  const visibleArrows = sortedArrows.filter(
    (a) => placed.has(a.from) && placed.has(a.to) && a.from !== a.to,
  );
  const pairDirected = new Set(visibleArrows.map((a) => `${a.from}\u0000${a.to}`));

  interface RoutedArrow {
    readonly arrow: ScreenMapSvgArrow;
    readonly srcSide: Side;
    readonly dstSide: Side;
    readonly isFirstStep: boolean;
    readonly reciprocal: boolean;
  }

  const routed: RoutedArrow[] = visibleArrows.map((arrow) => {
    const src = placed.get(arrow.from)!;
    const dst = placed.get(arrow.to)!;
    const isFirstStep = src.isContainer && dst.place.parent === src.place.name;
    const srcContainer = stepTopContainer.get(src.place.name) ?? null;
    const dstContainer = stepTopContainer.get(dst.place.name) ?? null;
    const sameParent =
      (src.place.object !== null && src.place.object === dst.place.object) ||
      (srcContainer !== null && srcContainer === dstContainer);
    const sides = isFirstStep
      ? { src: "bottom" as Side, dst: "top" as Side }
      : chooseSides(src.rect, dst.rect, sameParent);
    const reciprocal = !isFirstStep && pairDirected.has(`${arrow.to}\u0000${arrow.from}`);
    return { arrow, srcSide: sides.src, dstSide: sides.dst, isFirstStep, reciprocal };
  });

  // Assign port slots per (place, side) ordered by the other endpoint's coordinate to minimize crossings.
  const portLists = new Map<string, { key: string; sortCoord: number }[]>();
  const addPort = (placeName: string, side: Side, arrowKey: string, otherCenter: Point): void => {
    const k = `${placeName}\u0000${side}`;
    const list = portLists.get(k) ?? [];
    list.push({ key: arrowKey, sortCoord: side === "top" || side === "bottom" ? otherCenter.x : otherCenter.y });
    portLists.set(k, list);
  };
  routed.forEach((r, idx) => {
    if (r.isFirstStep) return;
    const ak = String(idx);
    addPort(r.arrow.from, r.srcSide, ak, centerOf(placed.get(r.arrow.to)!.rect));
    addPort(r.arrow.to, r.dstSide, ak, centerOf(placed.get(r.arrow.from)!.rect));
  });
  const portFraction = new Map<string, number>();
  for (const [k, list] of portLists) {
    list.sort((a, b) => a.sortCoord - b.sortCoord || cmpOrdinal(a.key, b.key));
    const n = list.length;
    list.forEach((item, i) => {
      portFraction.set(`${k}\u0000${item.key}`, (i + 1) / (n + 1));
    });
  }

  // Assemble SVG markup.
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" class="sm-svg" viewBox="0 0 ${canvasW} ${canvasH}" width="${canvasW}" height="${canvasH}" role="img" aria-label="${escXml(ariaLabel)}">`,
  );
  out.push(`<style>${SVG_STYLE}</style>`);
  out.push("<defs>");
  out.push(
    `<marker id="sm-arrow-free" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--sm-free)"/></marker>`,
  );
  out.push(
    `<marker id="sm-arrow-written" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="var(--sm-written)"/></marker>`,
  );
  out.push("</defs>");
  out.push(`<rect class="sm-bg" x="0" y="0" width="${canvasW}" height="${canvasH}" rx="10"/>`);

  // Optional title + Legend bar.
  let headerY = OUTER_PAD;
  if (opts.title) {
    out.push(`<text class="sm-title" x="${OUTER_PAD}" y="${headerY + 14}">${escXml(opts.title)}</text>`);
    headerY += 24;
  }
  if (showLegend) {
    const ly = headerY + 14;
    let lx = OUTER_PAD;
    out.push('<g class="sm-legend">');
    // Hand page swatch
    out.push(`<rect class="sm-box sm-box-hand" x="${lx}" y="${ly - 10}" width="16" height="12" rx="3"/>`);
    out.push(`<text class="sm-legend-text" x="${lx + 22}" y="${ly}">Hand page</text>`);
    lx += 94;
    // Frame swatch
    out.push(`<rect class="sm-box sm-box-frame" x="${lx}" y="${ly - 10}" width="16" height="12" rx="3"/>`);
    out.push(`<text class="sm-legend-text" x="${lx + 22}" y="${ly}">Frame</text>`);
    lx += 70;
    // Derived screen swatch
    out.push(`<rect class="sm-box sm-box-derived" x="${lx}" y="${ly - 10}" width="16" height="12" rx="3"/>`);
    out.push(`<text class="sm-legend-text" x="${lx + 22}" y="${ly}">Derived screen</text>`);
    lx += 116;
    // Step swatch
    out.push(`<rect class="sm-box sm-box-step" x="${lx}" y="${ly - 10}" width="16" height="12" rx="3"/>`);
    out.push(`<text class="sm-legend-text" x="${lx + 22}" y="${ly}">Step (inside page)</text>`);
    lx += 130;
    // Free arrow swatch
    out.push(
      `<line class="sm-arrow sm-arrow-free" x1="${lx}" y1="${ly - 4}" x2="${lx + 24}" y2="${ly - 4}" marker-end="url(#sm-arrow-free)"/>`,
    );
    out.push(`<text class="sm-legend-text" x="${lx + 30}" y="${ly}">Free arrow</text>`);
    lx += 98;
    // Written arrow swatch
    out.push(
      `<line class="sm-arrow sm-arrow-written" x1="${lx}" y1="${ly - 4}" x2="${lx + 24}" y2="${ly - 4}" marker-end="url(#sm-arrow-written)"/>`,
    );
    out.push(`<text class="sm-legend-text" x="${lx + 30}" y="${ly}">Written arrow (@opens)</text>`);
    out.push("</g>");
  }

  // 1. Object cluster backdrops.
  out.push('<g class="sm-clusters">');
  for (const cl of placedClusters) {
    out.push(
      `<g class="sm-cluster-group" data-object="${escXml(cl.objectName)}">` +
        `<rect class="sm-cluster" x="${round1(cl.rect.x)}" y="${round1(cl.rect.y)}" width="${round1(cl.rect.w)}" height="${round1(cl.rect.h)}" rx="10"/>` +
        `<text class="sm-cluster-title" x="${round1(cl.rect.x + 12)}" y="${round1(cl.rect.y + 19)}">${escXml(cl.objectName)}</text>` +
        "</g>",
    );
  }
  out.push("</g>");

  // 2. Container page boxes (drawn behind their nested steps and arrows).
  const drawPlaceBox = (item: PlacedBox): string => {
    const { place: p, rect: r, isContainer } = item;
    const kindClass = p.isFrame
      ? "sm-box-frame"
      : p.kind === "page"
        ? "sm-box-hand"
        : p.kind === "step"
          ? "sm-box-step"
          : "sm-box-derived";
    const reachClass = p.reachable ? "" : " sm-box-unreachable";
    const badge = badgeLabelOf(p);
    const badgeW = Math.ceil(badge.length * 6.1 + 12);
    const badgeX = r.x + r.w - badgeW - 8;
    const badgeY = r.y + 8;
    const badgeGroupClass = p.isFrame
      ? "sm-badge sm-badge-frame"
      : p.kind === "page"
        ? "sm-badge sm-badge-hand"
        : "sm-badge";
    const maxLabelChars = Math.max(8, Math.floor((r.w - badgeW - 26) / 7.5));
    const sub = subtitleOf(p);
    const maxSubChars = Math.max(10, Math.floor((r.w - 20) / 6.6));
    const tooltip = [
      `${p.label} (${p.name})`,
      `kind: ${badge}`,
      ...(p.address ? [`address: ${p.address}`] : []),
      ...(p.component ? [`component: ${p.component}`] : []),
      ...(!p.reachable ? ["unreachable from frames"] : []),
    ].join(" · ");

    const parts: string[] = [
      `<g class="sm-place" data-place="${escXml(p.name)}" data-kind="${escXml(p.kind)}"${p.isFrame ? ' data-frame="true"' : ""}${!p.reachable ? ' data-unreachable="true"' : ""}>`,
      `<title>${escXml(tooltip)}</title>`,
      `<rect class="sm-box ${kindClass}${reachClass}" x="${round1(r.x)}" y="${round1(r.y)}" width="${round1(r.w)}" height="${round1(r.h)}" rx="${isContainer ? 10 : 8}"/>`,
      `<text class="sm-label" x="${round1(r.x + 10)}" y="${round1(r.y + 20)}">${escXml(truncateText(p.label, maxLabelChars))}</text>`,
      `<g class="${badgeGroupClass}">` +
        `<rect class="sm-badge-rect" x="${round1(badgeX)}" y="${round1(badgeY)}" width="${badgeW}" height="16" rx="4"/>` +
        `<text class="sm-badge-text" x="${round1(badgeX + badgeW / 2)}" y="${round1(badgeY + 11.5)}" text-anchor="middle">${escXml(badge)}</text>` +
        "</g>",
      `<text class="sm-sub" x="${round1(r.x + 10)}" y="${round1(r.y + (isContainer ? 34 : 39))}">${escXml(truncateText(sub, maxSubChars))}</text>`,
      "</g>",
    ];
    return parts.join("");
  };

  out.push('<g class="sm-containers">');
  for (const item of placed.values()) {
    if (item.isContainer) out.push(drawPlaceBox(item));
  }
  out.push("</g>");

  // 3. Arrows (drawn above container backdrops and BEHIND leaf/step boxes so passing lines
  //    never cross box text; endpoint anchors sit 1px outside the target border so arrowheads
  //    remain crisp and unclipped). Free arrows FIRST (grey), written arrows SECOND (colored).
  const offsetOutside = (pt: Point, side: Side, dist: number): Point => {
    switch (side) {
      case "top":
        return { x: pt.x, y: pt.y - dist };
      case "bottom":
        return { x: pt.x, y: pt.y + dist };
      case "left":
        return { x: pt.x - dist, y: pt.y };
      case "right":
        return { x: pt.x + dist, y: pt.y };
    }
  };
  const drawArrowsOfKind = (kind: ScreenArrowKind): void => {
    out.push(`<g class="sm-arrows sm-arrows-${kind}">`);
    routed.forEach((r, idx) => {
      if (r.arrow.kind !== kind) return;
      const src = placed.get(r.arrow.from)!;
      const dst = placed.get(r.arrow.to)!;
      const ak = String(idx);
      let p1: Point;
      let p2: Point;
      if (r.isFirstStep) {
        p1 = { x: dst.rect.x + dst.rect.w / 2, y: src.rect.y + PAGE_HEADER_H - 6 };
        p2 = { x: dst.rect.x + dst.rect.w / 2, y: dst.rect.y - 1.5 };
      } else {
        const t1 = portFraction.get(`${r.arrow.from}\u0000${r.srcSide}\u0000${ak}`) ?? 0.5;
        const t2 = portFraction.get(`${r.arrow.to}\u0000${r.dstSide}\u0000${ak}`) ?? 0.5;
        p1 = anchorPoint(src.rect, r.srcSide, t1);
        p2 = offsetOutside(anchorPoint(dst.rect, r.dstSide, t2), r.dstSide, 1.5);
      }
      const pairOffset = r.reciprocal ? (r.arrow.from < r.arrow.to ? 12 : -12) : 0;
      const d = arrowPathD(p1, r.srcSide, p2, r.dstSide, pairOffset, r.isFirstStep);
      const marker = kind === "written" ? "url(#sm-arrow-written)" : "url(#sm-arrow-free)";
      out.push(
        `<path class="sm-arrow sm-arrow-${kind}" data-from="${escXml(r.arrow.from)}" data-to="${escXml(r.arrow.to)}" data-kind="${kind}" d="${d}" marker-end="${marker}">` +
          `<title>${escXml(`${r.arrow.from} → ${r.arrow.to} (${kind})`)}</title>` +
          "</path>",
      );
    });
    out.push("</g>");
  };
  drawArrowsOfKind("free");
  drawArrowsOfKind("written");

  // 4. Leaf & step boxes (drawn on top of passing arrows with opaque fills so text stays crisp).
  out.push('<g class="sm-places">');
  for (const item of placed.values()) {
    if (!item.isContainer) out.push(drawPlaceBox(item));
  }
  out.push("</g>");

  out.push("</svg>\n");
  return out.join("\n");
}
