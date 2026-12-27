// Value-position string literal extraction for `scanRetypedGeneratedNames`.
// Skips (a) string literals in TypeScript type positions (where importing a runtime
// constant does not compile) and (b) uses of a string that belongs to an unrelated
// string-literal union declared in the same file (at least one member is not an
// exported generated name).

interface Tok { kind: "ident" | "string" | "punct" | "other"; value: string; line: number; }
interface Span { start: number; end: number; }

const REGEX_PREV_KW = new Set(["return", "case", "in", "of", "typeof", "void", "delete", "throw", "new", "await", "yield", "else", "do"]);
const STMT_KW = new Set(["export", "import", "type", "interface", "const", "let", "var", "function", "class", "return", "if", "for", "while", "switch", "try", "throw", "async", "declare", "case", "default"]);
const TYPE_CONT = new Set(["|", "&", ".", "?", "extends", "infer", "keyof", "typeof", "readonly", "unique", "is", "asserts", "in", "out", "new"]);
const EXPR_STOP = new Set(["===", "!==", "==", "!=", "&&", "||", "??", "+", "-", "*", "/", "<=", ">=", ":"]);
const CMP_OP = new Set(["===", "!==", "==", "!="]);
const NON_GEN_LT = new Set(["return", "case", "in", "of", "await", "yield", "throw", "typeof", "new"]);
const FIELD_MOD = new Set(["readonly", "private", "public", "protected", "static", "override"]);
const TOK_RE = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\$])*`|[A-Za-z_$][\w$]*|\d[\w.]*|===|!==|==|!=|=>|&&|\|\||\?\?|\?\.|\.\.\.|<=|>=|\+\+|--|[{}()[\]<>,;:|&=?+\-*/!.`]/y;

function tokenizeTs(text: string): Tok[] {
  const out: Tok[] = [], tplDepths: number[] = [];
  let i = 0, line = 1;
  const n = text.length;
  const skipTpl = (): void => {
    while (i < n) {
      const ch = text[i]!;
      if (ch === "\\") { if (text[i + 1] === "\n") line++; i += 2; continue; }
      if (ch === "`") { i++; out.push({ kind: "other", value: "`", line }); return; }
      if (ch === "$" && text[i + 1] === "{") { i += 2; tplDepths.push(0); out.push({ kind: "other", value: "${", line }); return; }
      if (ch === "\n") line++;
      i++;
    }
  };
  while (i < n) {
    const c = text[i]!;
    if (c === "\n") { line++; i++; continue; }
    if (c <= " ") { i++; continue; }
    if (c === "/" && !"/=*".includes(text[i + 1] ?? "")) {
      const prev = out[out.length - 1];
      if (!prev || (prev.kind === "punct" && !")]}++--".includes(prev.value)) || (prev.kind === "ident" && REGEX_PREV_KW.has(prev.value))) {
        const re = /\/(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\\\n])+\/[a-z]*/y;
        re.lastIndex = i;
        if (re.exec(text) !== null) { out.push({ kind: "other", value: "/re/", line }); i = re.lastIndex; continue; }
      }
    }
    if (c === "{" && tplDepths.length > 0) { tplDepths[tplDepths.length - 1]!++; out.push({ kind: "punct", value: "{", line }); i++; continue; }
    if (c === "}" && tplDepths.length > 0) {
      if (tplDepths[tplDepths.length - 1] === 0) { tplDepths.pop(); i++; skipTpl(); continue; }
      tplDepths[tplDepths.length - 1]!--;
    }
    TOK_RE.lastIndex = i;
    const m = TOK_RE.exec(text);
    if (m === null) { i++; continue; }
    const raw = m[0]!, startLine = line;
    for (let k = 0; k < raw.length; k++) if (raw[k] === "\n") line++;
    i = TOK_RE.lastIndex;
    if (raw.startsWith("//") || raw.startsWith("/*")) continue;
    if (raw === "`") { skipTpl(); continue; }
    if (`"'` + "`" && (raw[0] === '"' || raw[0] === "'" || raw[0] === "`")) {
      out.push({ kind: "string", value: raw.slice(1, -1).replace(/\\([\s\S])/g, "$1"), line: startLine });
    } else if (/[A-Za-z_$]/.test(raw[0]!)) out.push({ kind: "ident", value: raw, line: startLine });
    else out.push({ kind: /\d/.test(raw[0]!) ? "other" : "punct", value: raw, line: startLine });
  }
  return out;
}

function matchDelim(tokens: readonly Tok[], open: number, o: string, c: string): number {
  for (let i = open, d = 0; i < tokens.length; i++) {
    if (tokens[i]!.value === o) d++;
    else if (tokens[i]!.value === c && --d === 0) return i;
  }
  return tokens.length - 1;
}

function scanTypeExpr(tokens: readonly Tok[], start: number, stopBraceArrow = false, stopExpr = false): number {
  let i = start, p = 0, b = 0, c = 0, a = 0, atom = false, closedParen = false;
  for (; i < tokens.length; i++) {
    const t = tokens[i]!, v = t.value;
    if (!p && !b && !c && !a) {
      if (";,)]}=".includes(v) || (stopExpr && EXPR_STOP.has(v))) break;
      if ((v === "=>" && !closedParen && stopBraceArrow) || (v === "{" && atom && stopBraceArrow)) break;
      if (atom && i > start && t.line > tokens[i - 1]!.line) {
        const pv = tokens[i - 1]!.value;
        if (!TYPE_CONT.has(pv) && pv !== "=>" && !"|&?:[<.".includes(v) && (STMT_KW.has(v) || "=(:".includes(tokens[i + 1]?.value ?? " "))) break;
      }
      if (atom && (v === "in" || v === "of")) break;
    }
    closedParen = false;
    if (v === "(") { p++; atom = false; } else if (v === ")") { if (!p) break; p--; atom = true; closedParen = !p; }
    else if (v === "[") { b++; atom = false; } else if (v === "]") { if (!b) break; b--; atom = true; }
    else if (v === "{") { c++; atom = false; } else if (v === "}") { if (!c) break; c--; atom = true; }
    else if (v === "<") { a++; atom = false; } else if (v === ">") { if (!a) break; a--; atom = true; }
    else atom = !(v === "|" || v === "&" || v === "=>" || v === "?" || v === ":" || v === "extends");
  }
  return i;
}

function matchGenericAngle(tokens: readonly Tok[], open: number): number {
  for (let i = open, a = 0, p = 0, b = 0, c = 0; i < tokens.length; i++) {
    const v = tokens[i]!.value;
    if (v === ";" || (!p && !b && !c && a === 1 && (v === "&&" || v === "||" || CMP_OP.has(v)))) return -1;
    if (v === "(") p++; else if (v === ")") { if (!p) return -1; p--; }
    else if (v === "[") b++; else if (v === "]") { if (!b) return -1; b--; }
    else if (v === "{") c++; else if (v === "}") { if (!c) return -1; c--; }
    else if (v === "<") a++; else if (v === ">" && --a === 0) {
      return ["(", "{", "`", "extends", "implements", ",", ")", ">"].includes(tokens[i + 1]?.value ?? "") ? i : -1;
    }
  }
  return -1;
}

function addAll(map: Map<string, Set<string>>, key: string, values: ReadonlySet<string>): void {
  const cur = map.get(key) ?? new Set<string>();
  for (const v of values) cur.add(v);
  map.set(key, cur);
}

function resolveUnion(tokens: readonly Tok[], s: number, e: number, named: ReadonlyMap<string, Set<string>>, exported: ReadonlySet<string>): Set<string> | undefined {
  while (s < e && tokens[s]!.value === "(" && matchDelim(tokens, s, "(", ")") === e - 1) { s++; e--; }
  if (s + 3 < e && (tokens[s]!.value === "Promise" || tokens[s]!.value === "Readonly") && tokens[s + 1]!.value === "<" && tokens[e - 1]!.value === ">") {
    return resolveUnion(tokens, s + 2, e - 1, named, exported);
  }
  const members = new Set<string>();
  let usedNamed = false, expect = true;
  for (let i = s; i < e; i++) {
    const t = tokens[i]!;
    if (t.value === "|") { if (expect && i > s) return undefined; expect = true; continue; }
    if (!expect) return undefined;
    if (t.kind === "string") { members.add(t.value); expect = false; }
    else if (t.kind === "ident" && (t.value === "null" || t.value === "undefined")) expect = false;
    else if (t.kind === "ident" && named.has(t.value)) { for (const m of named.get(t.value)!) members.add(m); usedNamed = true; expect = false; }
    else return undefined;
  }
  return usedNamed ? (members.size > 0 ? members : undefined) : (members.size >= 2 && [...members].some((m) => !exported.has(m)) ? members : undefined);
}

function collectProps(tokens: readonly Tok[], s: number, e: number, named: ReadonlyMap<string, Set<string>>, exported: ReadonlySet<string>, target: Map<string, Set<string>>): void {
  const disc = new Map<string, Set<string>>(), single = tokens[s]?.value === "{" && matchDelim(tokens, s, "{", "}") === e - 1;
  for (let i = s; i < e;) {
    if (tokens[i]!.value === "|") { i++; continue; }
    if (tokens[i]!.value !== "{") return;
    const close = matchDelim(tokens, i, "{", "}"); if (close >= e) return;
    for (let p = i + 1; p < close;) {
      if (tokens[p]!.value === "readonly") p++;
      const name = tokens[p]; let j = p + 1 + (tokens[p + 1]?.value === "?" ? 1 : 0);
      if (name?.kind !== "ident" || tokens[j]?.value !== ":") { p++; continue; }
      const end = scanTypeExpr(tokens, j + 1);
      if (single) { const u = resolveUnion(tokens, j + 1, end, named, exported); if (u) addAll(target, name.value, u); }
      else if (tokens[j + 1]?.kind === "string" && ";,}".includes(tokens[j + 2]?.value ?? "")) addAll(disc, name.value, new Set([tokens[j + 1]!.value]));
      p = Math.max(end, j + 1) + (";,".includes(tokens[end]?.value ?? " ") ? 1 : 0);
    }
    i = close + 1;
  }
  for (const [prop, vals] of disc) if (vals.size >= 2 && [...vals].some((v) => !exported.has(v))) addAll(target, prop, vals);
}

/** Value-position string literals in `text` excluding type positions and unrelated-union uses. */
export function valueStringLiterals(text: string, exported: ReadonlySet<string>): { value: string; line: number }[] {
  const tokens = tokenizeTs(text), inType = new Array<boolean>(tokens.length).fill(false);
  const mark = (s: number, e: number) => { for (let k = Math.max(0, s); k < Math.min(tokens.length, e); k++) inType[k] = true; };
  const typeDecls: { name: string; type: Span }[] = [], ifaceBodies: Span[] = [];
  const bindings: { name: string; type: Span; eqIdx: number }[] = [];
  const returns: { type: Span; bodyStart: number; bodyEnd: number }[] = [];
  const fnParams = new Map<string, { index: number; type: Span }[]>(), assertions = new Map<number, Span>();

  const scanParams = (open: number, close: number, fnName?: string) => {
    for (let i = open + 1, d = 0, idx = 0; i < close; i++) {
      const v = tokens[i]!.value;
      if ("([{<".includes(v)) d++; else if (")]}>".includes(v)) d--;
      else if (!d && v === ",") idx++;
      else if (!d && v === ":") {
        const end = scanTypeExpr(tokens, i + 1); mark(i + 1, end);
        const ni = tokens[i - 1]?.value === "?" ? i - 2 : i - 1;
        if (tokens[ni]?.kind === "ident") bindings.push({ name: tokens[ni]!.value, type: { start: i + 1, end }, eqIdx: -1 });
        if (fnName !== undefined) { const l = fnParams.get(fnName) ?? []; l.push({ index: idx, type: { start: i + 1, end } }); fnParams.set(fnName, l); }
        i = end - 1;
      }
    }
  };

  let inImport = false;
  for (let i = 0; i < tokens.length; i++) {
    if (inType[i]) continue;
    const v = tokens[i]!.value, prev = tokens[i - 1]?.value;
    const atStmt = prev === undefined || ";{}".includes(prev) || prev === "export" || prev === "declare";
    if (v === "import" && atStmt) { inImport = true; if (tokens[i + 1]?.kind === "string") { inType[i + 1] = true; inImport = false; } continue; }
    if (v === "from" && tokens[i + 1]?.kind === "string") { inType[i + 1] = true; inImport = false; continue; }
    if (v === ";") { inImport = false; continue; }
    if (v === "type" && atStmt && !inImport && tokens[i + 1]?.kind === "ident") {
      let j = i + 2; if (tokens[j]?.value === "<") { const gt = matchGenericAngle(tokens, j); if (gt > j) { mark(j, gt + 1); j = gt + 1; } }
      if (tokens[j]?.value === "=") { const end = scanTypeExpr(tokens, j + 1); mark(j + 1, end); typeDecls.push({ name: tokens[i + 1]!.value, type: { start: j + 1, end } }); i = end - 1; continue; }
    }
    if (v === "interface" && atStmt && tokens[i + 1]?.kind === "ident") {
      let j = i + 2; while (j < tokens.length && tokens[j]!.value !== "{" && tokens[j]!.value !== ";") j++;
      if (tokens[j]?.value === "{") { const close = matchDelim(tokens, j, "{", "}"); mark(i + 2, close + 1); ifaceBodies.push({ start: j, end: close + 1 }); i = close; continue; }
    }
    if ((v === "as" || v === "satisfies") && !inImport) { const end = scanTypeExpr(tokens, i + 1, false, true); mark(i + 1, end); assertions.set(i - 1, { start: i + 1, end }); i = end - 1; continue; }
    if ((v === "const" || v === "let" || v === "var" || (FIELD_MOD.has(v) && atStmt)) && tokens[i + 1]?.kind === "ident") {
      const j = i + 2 + (tokens[i + 2]?.value === "!" || tokens[i + 2]?.value === "?" ? 1 : 0);
      if (tokens[j]?.value === ":") { const end = scanTypeExpr(tokens, j + 1); mark(j + 1, end); bindings.push({ name: tokens[i + 1]!.value, type: { start: j + 1, end }, eqIdx: tokens[end]?.value === "=" ? end : -1 }); i = end - 1; continue; }
    }
    if (v === "(" && !["if", "while", "for", "switch", "catch"].includes(prev ?? "")) {
      const close = matchDelim(tokens, i, "(", ")"), after = tokens[close + 1]?.value;
      const isFnDecl = prev === "function" || prev === "*" || (tokens[i - 1]?.kind === "ident" && (tokens[i - 2]?.value === "function" || tokens[i - 2]?.value === "*"));
      let ok = isFnDecl || after === "=>", ret: Span | undefined, bs = -1, be = -1;
      if (after === ":") {
        const retEnd = scanTypeExpr(tokens, close + 2, true), afterRet = tokens[retEnd]?.value;
        if (afterRet === "=>" || afterRet === "{") {
          ok = true; mark(close + 2, retEnd); ret = { start: close + 2, end: retEnd };
          const bOpen = afterRet === "{" ? retEnd : (tokens[retEnd + 1]?.value === "{" ? retEnd + 1 : -1);
          if (bOpen >= 0) { bs = bOpen; be = matchDelim(tokens, bOpen, "{", "}"); }
        }
      }
      if (ok) {
        const fnName = prev === "=" && tokens[i - 2]?.kind === "ident" ? tokens[i - 2]!.value : (tokens[i - 1]?.kind === "ident" ? tokens[i - 1]!.value : undefined);
        scanParams(i, close, fnName);
        if (ret && bs >= 0) returns.push({ type: ret, bodyStart: bs, bodyEnd: be });
      }
      continue;
    }
    if (v === "<" && tokens[i - 1]?.kind === "ident" && !NON_GEN_LT.has(tokens[i - 1]!.value)) {
      const gt = matchGenericAngle(tokens, i); if (gt > i) { mark(i, gt + 1); i = gt; }
    }
  }

  const named = new Map<string, Set<string>>(), props = new Map<string, Set<string>>();
  for (let round = 0; round < 2; round++) {
    for (const d of typeDecls) { const u = resolveUnion(tokens, d.type.start, d.type.end, named, exported); if (u) named.set(d.name, u); else collectProps(tokens, d.type.start, d.type.end, named, exported, props); }
    for (const b of ifaceBodies) collectProps(tokens, b.start, b.end, named, exported, props);
    for (const b of bindings) if (tokens[b.type.start]?.value === "{") collectProps(tokens, b.type.start, matchDelim(tokens, b.type.start, "{", "}") + 1, named, exported, props);
  }

  const vars = new Map<string, Set<string>>(), colRanges: { start: number; end: number; union: Set<string> }[] = [], recRanges: { start: number; end: number; union: Set<string> }[] = [];
  for (const b of bindings) {
    const { start: s, end: e } = b.type;
    const u = resolveUnion(tokens, s, e, named, exported); if (u) addAll(vars, b.name, u);
    if (b.eqIdx < 0) continue;
    const s0 = tokens[s]?.value === "readonly" ? s + 1 : s;
    const cu = (e - s0 >= 3 && tokens[e - 2]!.value === "[" && tokens[e - 1]!.value === "]") ? resolveUnion(tokens, s0, e - 2, named, exported)
      : (s0 + 3 < e && ["Array", "ReadonlyArray", "Set", "ReadonlySet"].includes(tokens[s0]!.value) && tokens[s0 + 1]!.value === "<" && tokens[e - 1]!.value === ">" ? resolveUnion(tokens, s0 + 2, e - 1, named, exported) : undefined);
    const r = tokens[b.eqIdx + 1]?.value;
    if (cu && r === "[") colRanges.push({ start: b.eqIdx + 1, end: matchDelim(tokens, b.eqIdx + 1, "[", "]"), union: cu });
    else if (cu && r === "new" && tokens[b.eqIdx + 2]?.value === "Set" && tokens[b.eqIdx + 3]?.value === "(") colRanges.push({ start: b.eqIdx + 3, end: matchDelim(tokens, b.eqIdx + 3, "(", ")"), union: cu });
    const rs = s + 3 < e && tokens[s]!.value === "Partial" && tokens[s + 1]!.value === "<" && tokens[e - 1]!.value === ">" ? s + 2 : s, re = rs > s ? e - 1 : e;
    if (rs + 4 < re && tokens[rs]!.value === "Record" && tokens[rs + 1]!.value === "<" && tokens[re - 1]!.value === ">" && r === "{") {
      for (let k = rs + 2, d = 0; k < re - 1; k++) {
        const kv = tokens[k]!.value;
        if ("<([{".includes(kv)) d++; else if (">)]}".includes(kv)) d--;
        else if (kv === "," && !d) { const rku = resolveUnion(tokens, rs + 2, k, named, exported); if (rku) recRanges.push({ start: b.eqIdx + 1, end: matchDelim(tokens, b.eqIdx + 1, "{", "}"), union: rku }); break; }
      }
    }
  }
  const paramMap = new Map<string, Map<number, Set<string>>>();
  for (const [fn, ps] of fnParams) for (const p of ps) { const u = resolveUnion(tokens, p.type.start, p.type.end, named, exported); if (u) { const m = paramMap.get(fn) ?? new Map<number, Set<string>>(); m.set(p.index, u); paramMap.set(fn, m); } }
  const retRanges = returns.flatMap((r) => { const u = resolveUnion(tokens, r.type.start, r.type.end, named, exported); return u ? [{ bodyStart: r.bodyStart, bodyEnd: r.bodyEnd, union: u }] : []; });
  const exprUnion = (s: number, e: number) => e - s === 1 && tokens[s]?.kind === "ident" ? vars.get(tokens[s]!.value) : (e - s >= 3 && tokens[e - 1]?.kind === "ident" && (tokens[e - 2]?.value === "." || tokens[e - 2]?.value === "?.") ? props.get(tokens[e - 1]!.value) : undefined);

  const switches: { start: number; end: number; unrelated: boolean; exprUnion?: Set<string> }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (inType[i] || tokens[i]!.value !== "switch" || tokens[i + 1]?.value !== "(") continue;
    const cp = matchDelim(tokens, i + 1, "(", ")"); if (tokens[cp + 1]?.value !== "{") continue;
    const cb = matchDelim(tokens, cp + 1, "{", "}");
    let unrelated = false;
    for (let j = cp + 2, d = 0; j < cb; j++) {
      const v = tokens[j]!.value;
      if (v === "{") d++; else if (v === "}") d--;
      else if (!d && v === "case" && tokens[j + 1]?.kind === "string" && tokens[j + 2]?.value === ":" && !exported.has(tokens[j + 1]!.value)) { unrelated = true; break; }
    }
    const eu = exprUnion(i + 2, cp);
    switches.push({ start: cp + 1, end: cb, unrelated, ...(eu !== undefined && { exprUnion: eu }) });
  }

  const out: { value: string; line: number }[] = [];
  for (let k = 0; k < tokens.length; k++) {
    if (inType[k] || tokens[k]!.kind !== "string") continue;
    const val = tokens[k]!.value, prev = tokens[k - 1]?.value, next = tokens[k + 1]?.value, asrt = assertions.get(k);
    if (asrt && resolveUnion(tokens, asrt.start, asrt.end, named, exported)?.has(val)) continue;
    if (prev && CMP_OP.has(prev) && tokens[k - 2]?.kind === "ident" && ((tokens[k - 3]?.value === "." || tokens[k - 3]?.value === "?.") ? props.get(tokens[k - 2]!.value)?.has(val) : vars.get(tokens[k - 2]!.value)?.has(val))) continue;
    if (next && CMP_OP.has(next) && tokens[k + 2]?.kind === "ident") { let e = k + 3; while (tokens[e]?.value === "." || tokens[e]?.value === "?.") e += 2; if (exprUnion(k + 2, e)?.has(val)) continue; }
    if (prev === "case" && next === ":" && switches.some((sw) => k > sw.start && k < sw.end && (sw.unrelated || sw.exprUnion?.has(val)))) continue;
    if (prev === ":" && tokens[k - 2]?.kind === "ident" && tokens[k - 3]?.value !== "?" && props.get(tokens[k - 2]!.value)?.has(val)) continue;
    if ((next === ":" && recRanges.some((r) => k > r.start && k < r.end && r.union.has(val))) || colRanges.some((r) => k > r.start && k < r.end && r.union.has(val))) continue;
    let suppress = false;
    for (let j = k - 1, p = 0, b = 0, c = 0; j >= 0; j--) {
      const v = tokens[j]!.value;
      if (v === ")") { p++; continue; }
      if (v === "(") {
        if (!p) {
          const ps = tokens[j - 1]?.kind === "ident" ? paramMap.get(tokens[j - 1]!.value) : undefined;
          if (ps) { let idx = 0; for (let a = j + 1, d = 0; a < k; a++) { const av = tokens[a]!.value; if ("([{".includes(av)) d++; else if (")]}".includes(av)) d--; else if (av === "," && !d) idx++; } suppress = !!ps.get(idx)?.has(val); }
          break;
        }
        p--; continue;
      }
      if (v === "]") { b++; continue; } if (v === "[") { if (!b) break; b--; continue; }
      if (v === "}") { c++; continue; } if (v === "{") { if (!c) break; c--; continue; }
      if (p || b || c) continue;
      if (v === ";" || v === ",") break;
      if (v === "return") { suppress = retRanges.some((r) => k > r.bodyStart && k < r.bodyEnd && r.union.has(val)); break; }
      if (v === "=") {
        let t = j - 1; while (t >= 0 && inType[t]) t--;
        if (tokens[t]?.value === ":") t--; if (tokens[t]?.value === "!" || tokens[t]?.value === "?") t--;
        const tgt = tokens[t], bf = tokens[t - 1]?.value;
        if (tgt?.kind === "ident" && ((bf === "." || bf === "?.") ? props.get(tgt.value)?.has(val) : vars.get(tgt.value)?.has(val))) suppress = true;
        break;
      }
    }
    if (!suppress) out.push({ value: val, line: tokens[k]!.line });
  }
  return out;
}
