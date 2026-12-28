// Self-contained timings page for `metaobjects::timers`: zero external assets or dependencies,
// zero `node:` imports, no data in the HTML before the key is entered, strict SHA-256 CSP,
// in-memory Bearer key only, and fixed red/yellow/grey status rules (never green).

import { TIMERS_ROUTE_PATH } from "./timers-endpoint.js";

export const TIMERS_PAGE_ROUTE_PATH = `${TIMERS_ROUTE_PATH}/page`;
export const TIMERS_PAGE_CONTENT_TYPE = "text/html; charset=utf-8";

export interface TimersPageResponse {
  readonly body: string;
  readonly headers: Record<string, string>;
}

export const TIMERS_PAGE_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Timers</title>
<style>
:root {
  color-scheme: light dark;
  --page: #ECEFF5; --surface: #FBFCFF; --raised: #FFFFFF; --line: #D3DAEA;
  --text: #0A1436; --muted: #4D5878; --accent: #34558F; --accent-text: #2B4F94; --accent-soft: #DDE7F6;
  --wrong: #A81326; --wrong-tint: #FBE4E7; --look: #9A6200; --look-tint: #FEF2D2;
  --unknown: #5A657E; --unknown-tint: #E9EDF5; --bar: #2F4F8C; --bar-track: #E6ECF7;
  --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #0D1322; --surface: #18203C; --raised: #222C4E; --line: #34406A;
    --text: #ECF0FB; --muted: #AAB4D0; --accent: #9DB8E6; --accent-text: #A9C2EC; --accent-soft: #25355A;
    --wrong: #F47B84; --wrong-tint: #3B1B24; --look: #F2C65A; --look-tint: #382B14;
    --unknown: #96A3BF; --unknown-tint: #1B2338; --bar: #A9C4F2; --bar-track: #222E52;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--page); color: var(--text); font: 15px/1.45 var(--sans); -webkit-text-size-adjust: 100%; }
body { margin: 0; padding: 20px; }
h1 { margin: 0; font-size: 20px; font-weight: 800; letter-spacing: -.015em; }
p { margin: 0; }
[hidden] { display: none !important; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
#view-title:focus { outline: none; }
.gate { min-height: calc(100vh - 40px); display: grid; place-items: center; }
.gate-card { width: 100%; max-width: 380px; padding: 24px; background: var(--raised); border: 1px solid var(--line); border-radius: 14px; display: grid; gap: 14px; }
.gate-note { color: var(--muted); font-size: 14px; }
.field { display: grid; gap: 6px; font-size: 13.5px; font-weight: 600; color: var(--muted); }
.field input, .ctrl input, .ctrl select {
  font: 14px var(--sans); color: var(--text); background: var(--surface);
  border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px; min-height: 36px;
}
.btn {
  font: 700 13.5px var(--sans); color: var(--accent-text); background: var(--raised);
  border: 1px solid var(--line); border-radius: 8px; padding: 7px 14px; min-height: 36px; cursor: pointer; white-space: nowrap;
}
.btn:hover { background: var(--accent-soft); }
.btn.primary { background: var(--accent); color: var(--raised); border-color: var(--accent); }
.btn.primary:hover { opacity: .92; }
.btn:disabled { opacity: .55; cursor: wait; }
.err { color: var(--wrong); font-weight: 700; font-size: 14px; min-height: 20px; }
.meta-left { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; }
.err-inline { color: var(--wrong); font-weight: 700; }
.err-inline:empty { display: none; }
.view { max-width: 1200px; margin: 0 auto; }
.window { background: var(--raised); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; }
.bar { display: flex; flex-wrap: wrap; gap: 10px 12px; align-items: center; padding: 12px 16px; background: var(--surface); border-bottom: 1px solid var(--line); }
.bar h1 { margin-right: auto; }
.controls { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: center; }
.ctrl { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); white-space: nowrap; }
.find-ctrl input { width: 190px; }
.chk-ctrl { padding: 6px 10px; min-height: 36px; border: 1px solid var(--line); border-radius: 8px; background: var(--raised); color: var(--text); cursor: pointer; }
.chk-ctrl input { min-height: auto; width: 15px; height: 15px; margin: 0; accent-color: var(--accent); }
.meta { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; padding: 8px 16px; font-size: 13px; color: var(--muted); border-bottom: 1px solid var(--line); background: var(--raised); }
.legend { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
.mark { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 700; padding: 1px 7px; border-radius: 99px; white-space: nowrap; }
.mark-red { color: var(--wrong); background: var(--wrong-tint); border: 1px solid var(--wrong); }
.mark-yellow { color: var(--look); background: var(--look-tint); border: 1px solid var(--look); }
.mark-zero { color: var(--unknown); background: var(--unknown-tint); border: 1px solid var(--unknown); }
.twrap { overflow-x: auto; }
table.hot { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
table.hot th { padding: 0; border-bottom: 1px solid var(--line); text-align: right; white-space: nowrap; background: var(--surface); }
table.hot th:first-child { text-align: left; }
.sort-btn {
  display: inline-flex; align-items: center; gap: 4px; width: 100%; justify-content: flex-end;
  padding: 9px 10px; border: 0; background: transparent; color: var(--muted);
  font: 700 12px var(--sans); letter-spacing: .04em; text-transform: uppercase; cursor: pointer;
}
table.hot th:first-child .sort-btn { justify-content: flex-start; padding-left: 16px; }
table.hot th:last-child .sort-btn { padding-right: 16px; }
.sort-btn:hover, th[aria-sort="ascending"] .sort-btn, th[aria-sort="descending"] .sort-btn { color: var(--text); }
.arrow { font-size: 10px; display: inline-block; }
.arrow:empty { display: none; }
table.hot td { text-align: right; padding: 9px 10px; border-bottom: 1px solid var(--line); vertical-align: middle; white-space: nowrap; }
table.hot td:first-child { text-align: left; padding-left: 16px; white-space: normal; min-width: 210px; }
table.hot td:last-child { padding-right: 16px; }
table.hot tbody tr:last-child td { border-bottom: 0; }
.nm { display: block; font-weight: 700; overflow-wrap: anywhere; }
.sub { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; }
.kd { font-size: 12.5px; color: var(--muted); overflow-wrap: anywhere; }
table.hot tr.row-red td { background: var(--wrong-tint); }
table.hot tr.row-red td:first-child { box-shadow: inset 4px 0 var(--wrong); }
table.hot tr.row-yellow td { background: var(--look-tint); }
table.hot tr.row-yellow td:first-child { box-shadow: inset 4px 0 var(--look); }
table.hot tr.row-zero td { background: var(--unknown-tint); color: var(--unknown); }
table.hot tr.row-zero td:first-child { box-shadow: inset 4px 0 var(--unknown); }
table.hot tr.row-zero .nm, table.hot tr.row-zero .kd { color: var(--unknown); }
.emph-yellow { color: var(--look); font-weight: 700; }
.emph-red { color: var(--wrong); font-weight: 700; }
.share-cell { display: inline-flex; align-items: center; gap: 7px; justify-content: flex-end; }
.share-svg { width: 56px; height: 8px; display: block; flex: none; }
.share-bg { fill: var(--bar-track); }
.share-fg { fill: var(--bar); }
.share-pct { min-width: 34px; text-align: right; }
.empty { text-align: center !important; color: var(--muted); padding: 28px 16px !important; }
@media (max-width: 860px) {
  body { padding: 10px; }
  .bar { padding: 10px 12px; }
  .meta { padding: 8px 12px; }
  table.hot { font-size: 13px; }
  .sort-btn { padding: 8px 4px; font-size: 10.5px; letter-spacing: .02em; }
  table.hot th:first-child .sort-btn, table.hot td:first-child { padding-left: 10px; }
  table.hot th:last-child .sort-btn, table.hot td:last-child { padding-right: 10px; }
  table.hot td { padding: 8px 5px; }
  table.hot td:first-child { min-width: 220px; }
  .share-svg { width: 34px; height: 8px; }
  .share-pct { min-width: 28px; }
}
@media (max-width: 640px) {
  body { padding: 8px; }
  .bar, .controls { gap: 8px; }
  .controls { width: 100%; }
  .find-ctrl { flex: 1 1 100%; }
  .find-ctrl input { width: 100%; }
  .twrap { overflow-x: visible; }
  table.hot, table.hot thead, table.hot tbody, table.hot tr { display: block; }
  table.hot thead tr { display: flex; flex-wrap: wrap; gap: 5px; padding: 8px 10px; background: var(--surface); border-bottom: 1px solid var(--line); }
  table.hot th { display: inline-block; border: 0; background: transparent; }
  table.hot th .sort-btn, table.hot th:first-child .sort-btn, table.hot th:last-child .sort-btn {
    width: auto; padding: 5px 8px; border: 1px solid var(--line); border-radius: 7px; background: var(--raised);
  }
  table.hot th[aria-sort="ascending"] .sort-btn, table.hot th[aria-sort="descending"] .sort-btn { border-color: var(--accent); background: var(--accent-soft); }
  table.hot tbody tr {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px;
    padding: 12px; border-bottom: 1px solid var(--line); background: var(--raised);
  }
  table.hot tbody tr.row-red { background: var(--wrong-tint); box-shadow: inset 4px 0 var(--wrong); }
  table.hot tbody tr.row-yellow { background: var(--look-tint); box-shadow: inset 4px 0 var(--look); }
  table.hot tbody tr.row-zero { background: var(--unknown-tint); box-shadow: inset 4px 0 var(--unknown); }
  table.hot tbody tr:last-child { border-bottom: 0; }
  table.hot td { display: block; text-align: left; padding: 0; border: 0; background: transparent !important; box-shadow: none !important; white-space: normal; }
  table.hot td:first-child { grid-column: 1 / -1; min-width: 0; padding: 0 0 4px; }
  table.hot td:last-child { padding: 0; }
  table.hot td[data-label]::before {
    content: attr(data-label); display: block; font-size: 11px; font-weight: 700;
    letter-spacing: .03em; text-transform: uppercase; color: var(--muted);
  }
  table.hot tr.row-zero td[data-label]::before { color: var(--unknown); }
  table.hot td.empty { grid-column: 1 / -1; }
  .share-cell { justify-content: flex-start; }
  .share-pct { min-width: 0; text-align: left; }
}
</style>
</head>
<body>
<main id="gate" class="gate">
  <form id="gate-form" class="gate-card" autocomplete="off">
    <h1>Timers</h1>
    <p class="gate-note">Enter the timers key to read this process's timings.</p>
    <label class="field" for="key-in"><span>Key</span><input id="key-in" type="password" autocomplete="off" spellcheck="false" required></label>
    <div><button type="submit" id="open-btn" class="btn primary">Open</button></div>
    <p id="gate-err" class="err" role="alert" aria-live="assertive"></p>
  </form>
</main>
<main id="view" class="view" hidden>
  <section class="window" aria-label="Process timings">
    <div class="bar">
      <h1 id="view-title" tabindex="-1">Timers</h1>
      <div class="controls">
        <label class="ctrl find-ctrl"><span>Find</span><input id="find" type="search" placeholder="Name or kind" autocomplete="off" spellcheck="false"></label>
        <label class="ctrl chk-ctrl"><input id="zeros" type="checkbox"><span>Include zero calls</span></label>
        <label class="ctrl"><span>Rows</span><select id="limit"><option value="25">25</option><option value="50" selected>50</option><option value="100">100</option><option value="500">500</option><option value="0">All</option></select></label>
        <button type="button" id="refresh" class="btn">Refresh</button>
      </div>
    </div>
    <div class="meta">
      <div class="meta-left"><span id="summary" aria-live="polite"></span><span id="view-err" class="err-inline" role="alert" aria-live="assertive"></span></div>
      <div class="legend" aria-label="Status rules">
        <span class="mark mark-red">! Failing (&gt;5%)</span>
        <span class="mark mark-yellow">&#9650; Slow (p95 &gt; 1 s) or 1&#8211;5% failing</span>
        <span class="mark mark-zero">&#9675; No calls</span>
      </div>
    </div>
    <div class="twrap">
      <table class="hot">
        <thead>
          <tr>
            <th scope="col" aria-sort="none"><button type="button" class="sort-btn" data-col="name">Model part<span class="arrow" aria-hidden="true"></span></button></th>
            <th scope="col" aria-sort="none"><button type="button" class="sort-btn" data-col="calls">Calls<span class="arrow" aria-hidden="true"></span></button></th>
            <th scope="col" aria-sort="none"><button type="button" class="sort-btn" data-col="p50Ms">Half under<span class="arrow" aria-hidden="true"></span></button></th>
            <th scope="col" aria-sort="none"><button type="button" class="sort-btn" data-col="p95Ms">95 of 100 under<span class="arrow" aria-hidden="true"></span></button></th>
            <th scope="col" aria-sort="none"><button type="button" class="sort-btn" data-col="maxMs">Slowest<span class="arrow" aria-hidden="true"></span></button></th>
            <th scope="col" aria-sort="none"><button type="button" class="sort-btn" data-col="failPct">Failed<span class="arrow" aria-hidden="true"></span></button></th>
            <th scope="col" aria-sort="descending"><button type="button" class="sort-btn" data-col="share">Share of time<span class="arrow" aria-hidden="true">&#9660;</span></button></th>
          </tr>
        </thead>
        <tbody id="rows"></tbody>
      </table>
    </div>
  </section>
</main>
<script>
(function () {
  "use strict";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const endpoint = location.pathname.replace(/\/page\/?$/, "") || "/timers";
  const $ = (id) => document.getElementById(id);
  const gate = $("gate"), gateForm = $("gate-form"), keyIn = $("key-in"), openBtn = $("open-btn"), gateErr = $("gate-err");
  const view = $("view"), viewTitle = $("view-title"), findIn = $("find"), zerosIn = $("zeros"), limitIn = $("limit");
  const refreshBtn = $("refresh"), summaryEl = $("summary"), viewErr = $("view-err"), tbody = $("rows");
  const sortBtns = Array.from(document.querySelectorAll(".sort-btn"));
  let apiKey = "", allRows = [], sinceLabel = "", sortCol = "share", sortDir = "desc";

  const fmtInt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  function fmtDur(ms) {
    if (ms <= 0) return "0 ms";
    if (ms < 1) return Number(ms.toFixed(2)) + " ms";
    if (ms < 10) return Number(ms.toFixed(1)) + " ms";
    if (ms < 1000) return Math.round(ms) + " ms";
    if (ms > 1000 && ms < 1050) return Math.ceil(ms) + " ms";
    return Number((ms / 1000).toFixed(1)) + " s";
  }
  function fmtFail(failed, calls) {
    if (calls <= 0) return "\u2013";
    if (failed <= 0) return "0%";
    const pct = (failed / calls) * 100;
    if (pct < 0.1) return "<0.1%";
    if (pct < 1) return Math.floor((failed * 1000) / calls) / 10 + "%";
    if (failed * 100 > calls * 5 && pct < 5.1) return (Math.ceil((failed * 10000) / calls) / 100).toFixed(2) + "%";
    return (pct < 10 ? Number(pct.toFixed(1)) : Math.round(pct)) + "%";
  }
  function classify(r) {
    if (r.calls <= 0) return { cls: "zero", sign: "\u25cb", word: "No calls", slow: false, fail: false };
    const over5 = r.failed * 100 > r.calls * 5;
    const oneTo5 = !over5 && r.failed * 100 >= r.calls;
    const slow = r.p95Ms > 1000;
    if (over5) return { cls: "red", sign: "!", word: "Failing", slow: slow, fail: true };
    if (slow && oneTo5) return { cls: "yellow", sign: "\u25b2", word: "Slow, failing", slow: true, fail: true };
    if (slow) return { cls: "yellow", sign: "\u25b2", word: "Slow", slow: true, fail: false };
    if (oneTo5) return { cls: "yellow", sign: "\u25b2", word: "Failing", slow: false, fail: true };
    return { cls: "", sign: "", word: "", slow: false, fail: false };
  }
  function numVal(r, col, dir) {
    if (col === "calls") return r.calls;
    if (col === "share") return r.totalMs;
    return r.calls <= 0 ? (dir === "asc" ? Infinity : -1) : r[col];
  }
  function compareRows(a, b) {
    const sign = sortDir === "asc" ? 1 : -1;
    let d = 0;
    if (sortCol === "name") {
      d = (a.name < b.name ? -1 : a.name > b.name ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) * sign;
    } else {
      const av = numVal(a, sortCol, sortDir), bv = numVal(b, sortCol, sortDir);
      d = av === bv ? 0 : (av < bv ? -1 : 1) * sign;
    }
    return d || (b.totalMs - a.totalMs) || (b.calls - a.calls) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);
  }
  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }
  function makeShareCell(r) {
    const wrap = document.createElement("span");
    wrap.className = "share-cell";
    const svg = svgEl("svg", { class: "share-svg", viewBox: "0 0 56 8", "aria-hidden": "true" });
    svg.appendChild(svgEl("rect", { class: "share-bg", width: "56", height: "8", rx: "4" }));
    if (r.sharePct > 0) {
      svg.appendChild(svgEl("rect", { class: "share-fg", width: String(Math.max(4, Math.min(56, Math.round(r.sharePct * 0.56)))), height: "8", rx: "4" }));
    }
    const pct = document.createElement("span");
    pct.className = "share-pct";
    pct.textContent = Math.round(r.sharePct) + "%";
    wrap.append(svg, pct);
    return wrap;
  }
  function cell(label, text, cls) {
    const td = document.createElement("td");
    td.dataset.label = label;
    if (text !== undefined) td.textContent = text;
    if (cls) td.className = cls;
    return td;
  }
  function render() {
    for (const btn of sortBtns) {
      const active = btn.dataset.col === sortCol;
      btn.parentElement.setAttribute("aria-sort", active ? (sortDir === "asc" ? "ascending" : "descending") : "none");
      btn.querySelector(".arrow").textContent = active ? (sortDir === "asc" ? "\u25b2" : "\u25bc") : "";
    }
    const q = findIn.value.trim().toLowerCase(), incZero = zerosIn.checked, cap = Number(limitIn.value);
    const pool = allRows.filter((r) => (incZero || r.calls > 0) && (q === "" || r.name.toLowerCase().includes(q) || r.kind.toLowerCase().includes(q)));
    pool.sort(compareRows);
    const shown = cap > 0 ? pool.slice(0, cap) : pool;
    summaryEl.textContent = "Showing " + fmtInt(shown.length) + " of " + fmtInt(pool.length) + (sinceLabel ? " \u00b7 Since " + sinceLabel : "");
    if (shown.length === 0) {
      const tr = document.createElement("tr"), td = document.createElement("td");
      td.colSpan = 7; td.className = "empty";
      td.textContent = q ? "No matching timers." : "No calls recorded yet.";
      tr.appendChild(td); tbody.replaceChildren(tr); return;
    }
    const frag = document.createDocumentFragment();
    for (const r of shown) {
      const st = r.state, tr = document.createElement("tr");
      if (st.cls) tr.className = "row-" + st.cls;
      const tdName = document.createElement("td"), nm = document.createElement("span"), sub = document.createElement("span"), kd = document.createElement("span");
      nm.className = "nm"; nm.textContent = r.name;
      sub.className = "sub"; kd.className = "kd"; kd.textContent = r.kind;
      sub.appendChild(kd);
      if (st.cls) {
        const badge = document.createElement("span");
        badge.className = "mark mark-" + st.cls;
        badge.textContent = st.sign + " " + st.word;
        sub.appendChild(badge);
      }
      tdName.append(nm, sub);
      const p95Text = (r.calls > 0 ? fmtDur(r.p95Ms) : "\u2013") + (st.cls === "yellow" && st.slow ? " \u25b2" : "");
      const failText = fmtFail(r.failed, r.calls) + (st.cls === "red" ? " !" : st.cls === "yellow" && st.fail ? " \u25b2" : "");
      const tdShare = cell("Share of time");
      tdShare.appendChild(makeShareCell(r));
      tr.append(
        tdName,
        cell("Calls", fmtInt(r.calls)),
        cell("Half under", r.calls > 0 ? fmtDur(r.p50Ms) : "\u2013"),
        cell("95 of 100 under", p95Text, st.cls === "yellow" && st.slow ? "emph-yellow" : ""),
        cell("Slowest", r.calls > 0 ? fmtDur(r.maxMs) : "\u2013"),
        cell("Failed", failText, st.cls === "red" ? "emph-red" : st.cls === "yellow" && st.fail ? "emph-yellow" : ""),
        tdShare
      );
      frag.appendChild(tr);
    }
    tbody.replaceChildren(frag);
  }
  function lockWithNotFound() {
    apiKey = ""; allRows = []; sinceLabel = ""; tbody.replaceChildren(); viewErr.textContent = "";
    view.hidden = true; gate.hidden = false; gateErr.textContent = "Not found"; keyIn.focus();
  }
  function showReadError(unlocking) {
    const msg = "Could not read the timings. Try again.";
    if (unlocking) { gateErr.textContent = msg; keyIn.focus(); }
    else { viewErr.textContent = msg; }
  }
  async function load(key, unlocking) {
    openBtn.disabled = true; refreshBtn.disabled = true;
    try {
      const jsonRes = await fetch(endpoint + "?includeZero=true&top=2147483647", {
        method: "GET", headers: { Authorization: "Bearer " + key, Accept: "application/json" },
        cache: "no-store", credentials: "same-origin", referrerPolicy: "no-referrer"
      });
      if (jsonRes.status === 401 || jsonRes.status === 404) { lockWithNotFound(); return; }
      if (!jsonRes.ok) { showReadError(unlocking); return; }
      let raw;
      try { raw = await jsonRes.json(); } catch (_) { showReadError(unlocking); return; }
      if (!Array.isArray(raw)) { showReadError(unlocking); return; }
      let since = "";
      try {
        const txtRes = await fetch(endpoint + "?top=1", {
          method: "GET", headers: { Authorization: "Bearer " + key, Accept: "text/plain" },
          cache: "no-store", credentials: "same-origin", referrerPolicy: "no-referrer"
        });
        if (txtRes.ok) {
          const m = /^since:\s+([^\r\n]+?)(?:\s{2,}copy:\s+\S+)?$/m.exec(await txtRes.text());
          if (m) since = m[1].trim().replace(" (process start)", " UTC (process start)");
        }
      } catch (_) {}
      let grandTotalMs = 0;
      for (const r of raw) { const t = Number(r.totalMs); if (Number.isFinite(t) && t > 0) grandTotalMs += t; }
      allRows = raw.map((r) => {
        const calls = Number(r.calls) || 0, failed = Number(r.failed) || 0, totalMs = Number(r.totalMs) || 0;
        const row = {
          name: String(r.name ?? ""), kind: String(r.kind ?? ""), calls: calls, failed: failed, totalMs: totalMs,
          p50Ms: Number(r.p50Ms) || 0, p95Ms: Number(r.p95Ms) || 0, maxMs: Number(r.maxMs) || 0,
          failPct: calls > 0 ? (failed / calls) * 100 : -1,
          sharePct: grandTotalMs > 0 ? (totalMs / grandTotalMs) * 100 : 0
        };
        row.state = classify(row);
        return row;
      });
      apiKey = key; sinceLabel = since; keyIn.value = ""; gateErr.textContent = ""; viewErr.textContent = "";
      gate.hidden = true; view.hidden = false; render();
      if (unlocking) viewTitle.focus();
    } catch (_) { showReadError(unlocking); }
    finally { openBtn.disabled = false; refreshBtn.disabled = false; }
  }
  gateForm.addEventListener("submit", (e) => { e.preventDefault(); if (keyIn.value !== "") void load(keyIn.value, true); });
  refreshBtn.addEventListener("click", () => { if (apiKey !== "") void load(apiKey, false); });
  findIn.addEventListener("input", render);
  zerosIn.addEventListener("change", render);
  limitIn.addEventListener("change", render);
  for (const btn of sortBtns) {
    btn.addEventListener("click", () => {
      const col = btn.dataset.col;
      if (sortCol === col) sortDir = sortDir === "asc" ? "desc" : "asc";
      else { sortCol = col; sortDir = col === "name" ? "asc" : "desc"; }
      render();
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !view.hidden && document.activeElement !== findIn && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || "")) {
      e.preventDefault(); findIn.focus();
    }
  });
})();
</script>
</body>
</html>
`;

const ENCODER = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function extractInlineBlock(html: string, tag: "style" | "script"): string {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(html);
  if (m === null) throw new Error(`timers page missing inline <${tag}> block`);
  return m[1]!;
}

function buildHeaders(scriptSource: string, styleSource: string): Record<string, string> {
  return {
    "content-type": TIMERS_PAGE_CONTENT_TYPE,
    "content-security-policy":
      `default-src 'none'; script-src ${scriptSource}; style-src ${styleSource}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
}

let cachedHashedResponse: Promise<TimersPageResponse> | undefined;

/** Build the self-contained timings page document and its strict SHA-256 CSP headers. */
export function timersPageResponse(): Promise<TimersPageResponse> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined || typeof subtle.digest !== "function") {
    return Promise.reject(new Error("timersPageResponse requires Web Crypto SubtleCrypto (crypto.subtle.digest)"));
  }
  if (cachedHashedResponse === undefined) {
    cachedHashedResponse = (async () => {
      const [styleDigest, scriptDigest] = await Promise.all([
        subtle.digest("SHA-256", ENCODER.encode(extractInlineBlock(TIMERS_PAGE_HTML, "style"))),
        subtle.digest("SHA-256", ENCODER.encode(extractInlineBlock(TIMERS_PAGE_HTML, "script"))),
      ]);
      return {
        body: TIMERS_PAGE_HTML,
        headers: buildHeaders(`'sha256-${toBase64(new Uint8Array(scriptDigest))}'`, `'sha256-${toBase64(new Uint8Array(styleDigest))}'`),
      };
    })();
  }
  return cachedHashedResponse;
}
