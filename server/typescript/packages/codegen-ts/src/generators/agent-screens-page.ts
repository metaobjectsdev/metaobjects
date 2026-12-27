// `agent/screens.md` — the text counterpart of the docs-site Screens page, for a coding agent.
//
// Reads `buildScreensDocData(root, { projectRoot })` (which reuses `screensPlacesModelOf` and
// `screenMap(root)`), so the agent page carries the exact same places, labels, kinds, addresses,
// access rules, bound components, and incoming/outgoing arrows as the Screens page in `docs-site`.
//
// Returns "" when the model declares neither written `place.page` nor `app.client @shell` frames,
// so existing models without screen places emit no new file.

import type { MetaRoot } from "@metaobjectsdev/metadata";
import { GENERATED_HEADER } from "../constants.js";
import { buildScreensDocData, hasScreensPlaces } from "../screens-places-walk.js";
import { TsWriter } from "../writer/ts-writer.js";

const GENERATED_MARKER = `<!-- ${GENERATED_HEADER} — DO NOT EDIT. -->`;

function mdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function formatArrowList(
  items: readonly { readonly target: string; readonly kind: "free" | "written" }[],
): string {
  if (items.length === 0) return "—";
  return items.map((a) => `\`${mdCell(a.target)}\` (${a.kind})`).join(", ");
}

/**
 * Render `agent/screens.md` for `root`. Returns `""` when the model declares no written places
 * or `app.client @shell` frames.
 */
export function renderAgentScreensPage(root: MetaRoot, projectRoot?: string): string {
  if (!hasScreensPlaces(root)) return "";
  const data = buildScreensDocData(root, {
    ...(projectRoot !== undefined && { projectRoot }),
  });
  if (data.places.length === 0) return "";

  const w = new TsWriter();
  w.line(GENERATED_MARKER);
  w.blank();
  w.line("# Screens");
  w.blank();
  w.line(
    "Every screen place and move declared or derived from the model. Read this before adding a " +
      "page, changing `@opens`, or wiring `defineScreens({ pages })`.",
  );
  w.blank();
  w.line(
    `- **Places:** ${data.places.length} · **Arrows:** ${data.arrows.length} ` +
      `(${data.arrows.filter((a) => a.kind === "free").length} free, ` +
      `${data.arrows.filter((a) => a.kind === "written").length} written)`,
  );

  if (data.frames.length > 0) {
    w.blank();
    w.line("## Frames");
    w.blank();
    for (const f of data.frames) {
      w.line(`- \`${mdCell(f.name)}\` (${mdCell(f.label)}): ${f.places.length} reachable place(s)`);
    }
  }

  w.blank();
  w.line("## Places");
  w.blank();
  w.line("| Place | Label | Kind | Address | Who may open | Component | Arrows in | Arrows out |");
  w.line("|---|---|---|---|---|---|---|---|");

  for (const p of data.places) {
    const placeFlags: string[] = [];
    if (p.parent !== null) placeFlags.push(`step of \`${mdCell(p.parent)}\``);
    if (!p.reachable) placeFlags.push("unreachable");
    const placeCell =
      placeFlags.length > 0 ? `\`${mdCell(p.name)}\` (${placeFlags.join(", ")})` : `\`${mdCell(p.name)}\``;
    const kindCell = p.isFrame ? "frame" : p.kind === "page" ? "hand page" : p.kind;
    const addressCell = p.address ? `\`${mdCell(p.address)}\`` : "—";
    const componentCell = p.component ? `\`${mdCell(p.component)}\`` : "—";
    const arrowsIn = formatArrowList(p.arrowsIn.map((a) => ({ target: a.from, kind: a.kind })));
    const arrowsOut = formatArrowList(p.arrowsOut.map((a) => ({ target: a.to, kind: a.kind })));

    w.line(
      `| ${placeCell} | ${mdCell(p.label)} | \`${mdCell(kindCell)}\` | ${addressCell} | ${mdCell(p.whoMayOpen)} | ${componentCell} | ${arrowsIn} | ${arrowsOut} |`,
    );
  }

  return w.toString();
}
