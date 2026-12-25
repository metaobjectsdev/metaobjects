import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { pinDocsRefs } from "@metaobjectsdev/metadata";
import { JOINED_CAPABILITIES_FILE, joinNames, portDisplayNames, readJoinedCapabilities, withoutBlockMarkers } from "./joined-capabilities.js";
import {
  CONFORMANCE_CHECK_PATH, CONFORMANCE_CHECK_TEMPLATE, CONFORMANCE_REVIEW_PATH, CONFORMANCE_REVIEW_TEMPLATE,
  conformanceVars,
} from "./conformance.js";
import {
  SKILL_NAMES, SERVER_LANGS, CLIENT_FRAMEWORKS, DEFAULT_SKILLS_DIR, normalizeSkillsDir,
  type AssembledFile, type Stack,
} from "./types.js";

// Language/framework reference fragments are stack-scoped, and so is a `<token>-<topic>.md`
// split out of one; any other fragment (capability-checklist, requirements, ...) is universal
// and always installs. The requirements pages used to be gated on the project declaring a
// `requirement.*` node, observed when `meta init` ran — which is before a new project has
// written any, so the pages a project needed once it did were never installed and nothing
// said so. A page on disk costs nothing until it is opened.
const SCOPED_FRAGMENT_TOKENS = new Set<string>([...SERVER_LANGS, ...CLIENT_FRAMEWORKS]);

/**
 * The stack token a fragment is scoped by, or undefined for a universal fragment.
 * `typescript.md` and a topic split out of it, `typescript-retargeting.md`, are both scoped
 * by `typescript`; `capability-checklist.md` names no token and always installs.
 */
function fragmentScope(name: string): string | undefined {
  if (SCOPED_FRAGMENT_TOKENS.has(name)) return name;
  const dash = name.indexOf("-");
  const prefix = dash > 0 ? name.slice(0, dash) : undefined;
  return prefix !== undefined && SCOPED_FRAGMENT_TOKENS.has(prefix) ? prefix : undefined;
}

interface ServerMeta {
  displayName: string;
  install: string;
  codegenCommand: string;
  /** The "before you call it done" line for this port: its own drift gate, which also runs the
   *  requirement gate. Markdown, no trailing period. */
  verifyStep: string;
}

function readServerMeta(contentRoot: string, server: string): ServerMeta | undefined {
  const p = join(contentRoot, "servers", `${server}.meta.json`);
  if (!existsSync(p)) return undefined;
  return JSON.parse(readFileSync(p, "utf8")) as ServerMeta;
}

/** Describe only what the stack declares — never a migration binding (the tool states
 *  invariants; the project states bindings). See issue #1. */
function stackLine(stack: Stack): string {
  const serverPart = stack.servers.length ? stack.servers.join(", ") + " server" : "no server";
  const clientPart = stack.clients.length ? stack.clients.join(", ") + " client" : "no client";
  return `Stack: ${serverPart}, ${clientPart}.`;
}

/** What the loop says when the stack declares nothing it could give a generate step for. */
const NO_STACK_LOOP =
  "No server language is declared for this project, so this file names no generate step. " +
  "Declare it and refresh: `meta init --docs-only --refresh-docs --server " +
  "<typescript|java|kotlin|csharp|python|rust>`.\n\n";

/**
 * The working loop's generate steps, one fragment per declared server
 * (`templates/loops/<server>.md`, in SERVER_LANGS order) plus the web-client fragment when the
 * stack declares a client. A polyglot stack gets each of its ports; a stack gets none it does
 * not declare, so a Python project is never told to edit a `metaobjects.config.ts`.
 */
function stackLoops(contentRoot: string, stack: Stack): string {
  const parts = stack.servers.map((s) => readFileSync(join(contentRoot, "templates", "loops", `${s}.md`), "utf8"));
  if (stack.clients.length > 0) parts.push(readFileSync(join(contentRoot, "templates", "loops", "client.md"), "utf8"));
  return parts.length > 0 ? parts.join("\n") : NO_STACK_LOOP;
}

/** One "before you call it done" bullet per declared server, and one for a web client generated
 *  by the Node CLI when no TypeScript server already covers it. */
function verifySteps(contentRoot: string, stack: Stack): string {
  const lines: string[] = [];
  for (const s of stack.servers) {
    const meta = readServerMeta(contentRoot, s);
    // Java and Kotlin share one Maven goal; say it once.
    const line = meta === undefined ? undefined : `- ${meta.verifyStep}.\n`;
    if (line !== undefined && !lines.includes(line)) lines.push(line);
  }
  if (stack.clients.length > 0 && !stack.servers.includes("typescript")) {
    lines.push("- `npx meta verify --codegen` (the generated web client).\n");
  }
  return lines.join("");
}

/** The capability row whose ports generate a business-rules service layer. */
const SERVICE_ROW = "business-rules-services";
/** The capability row whose ports generate a test stub per requirement claim. */
const REQUIREMENT_TESTS_ROW = "requirement-tests";

/** The ports of the stack that have a capability row, read from the joined list. A stack that
 *  declares no server is told about every port that has it. */
function portsInStack(contentRoot: string, stack: Stack, id: string): string[] {
  const row = readJoinedCapabilities(contentRoot)?.rows.find((r) => r.id === id);
  if (row === undefined) throw new Error(`agent-context: no capability row ${id} in ${JOINED_CAPABILITIES_FILE}`);
  return stack.servers.length === 0 ? row.ports : row.ports.filter((p) => (stack.servers as readonly string[]).includes(p));
}

/**
 * What enforces declared business rules in this stack, from the shared capability list's
 * service row, so a stack whose ports ship no service generator is never told to wire one.
 */
function serviceSentence(contentRoot: string, stack: Stack): string {
  const inStack = portsInStack(contentRoot, stack, SERVICE_ROW);
  const names = portDisplayNames(contentRoot);
  if (inStack.length === 0) {
    return "The generated `service` and `service-routes` shells serve declared operations and ask their `@permission` points. " +
      "No port in this stack generates a business-rules service layer: only transitions and state rules need your own service code, and `verify` still checks the declarations.";
  }
  const wire = !inStack.includes("typescript")
    ? ""
    : inStack.length === 1
      ? "; `meta init --with-services` wires them"
      : "; `meta init --with-services` wires the TypeScript ones";
  return `The ${joinNames(inStack.map((p) => names[p] ?? p))} service generators enforce them${wire}.`;
}

/**
 * The requirement-test bullet of the loop's step 0, from the shared capability list's
 * `requirement-tests` row, so a stack whose ports ship no such generator is never told to wire one.
 */
function requirementTestsStep(contentRoot: string, stack: Stack): string {
  const inStack = portsInStack(contentRoot, stack, REQUIREMENT_TESTS_ROW);
  const names = portDisplayNames(contentRoot);
  if (inStack.length === 0) {
    return "- No port in this stack generates requirement tests: write one test per functional L4/L5\n" +
      "  claim yourself, skipped while it is `planned`.\n";
  }
  const where = stack.servers.length > 0 && inStack.length < stack.servers.length
    ? ` (${joinNames(inStack.map((p) => names[p] ?? p))})`
    : "";
  return `- Wire the \`requirement-tests\` generator${where}: every functional L4/L5 claim gets a test stub,\n` +
    "  skipped while it is `planned` and failing once it is `live` until you write it.\n";
}

/**
 * Substitute `{{var}}` and the two section forms `{{#name}}…{{/name}}` (render when the
 * flag is true) and `{{^name}}…{{/name}}` (render when it is false).
 *
 * Sections do NOT nest — one pass, non-greedy to the matching close tag — which is all the
 * always-on template needs. An unknown variable or section name THROWS, and so does any
 * section tag left standing after the pass (mistyped close tag, unclosed section, nesting):
 * a silently empty substitution, or a literal `{{#…}}` shipped into a file an agent is told
 * to trust, is the failure this whole surface exists to prevent.
 */
function applyTemplate(
  tpl: string,
  vars: Record<string, string>,
  sections: Record<string, boolean>,
): string {
  const resolved = tpl.replace(
    /\{\{([#^])(\w+)\}\}\n?([\s\S]*?)\{\{\/\2\}\}\n?/g,
    (_m, sigil: string, name: string, body: string) => {
      if (!(name in sections)) {
        throw new Error(`agent-context: unknown template section {{${sigil}${name}}}`);
      }
      // `#` shows its body when the flag is true, `^` when it is false.
      const shownWhen = sigil === "#";
      return sections[name] === shownWhen ? body : "";
    },
  );
  // A section tag that SURVIVED the pass above is malformed — a mistyped close tag, an
  // unclosed section, or a nested one (the single non-greedy pass matches the first close
  // tag, leaving the inner pair behind). Every one of those would otherwise ship a literal
  // `{{#…}}` into a file an agent is told to trust, which is the failure this mechanism
  // exists to prevent, so the leftover is an ERROR rather than passed through. The
  // variable pass below cannot catch it: `{{#a}}` is not a `\w+` match.
  const leftover = resolved.match(/\{\{[#^/]\w*\}\}/);
  if (leftover !== null) {
    throw new Error(
      `agent-context: unresolved template section tag ${leftover[0]} — a section must be a ` +
        "well-formed {{#name}}…{{/name}} or {{^name}}…{{/name}} pair, and sections do not nest",
    );
  }
  return resolved.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => {
    if (!(k in vars)) throw new Error(`agent-context: unknown template variable {{${k}}}`);
    return vars[k]!;
  });
}

/** Where the always-on file goes, relative to the project root. */
export const ALWAYS_ON_PATH = ".metaobjects/AGENTS.md";

/**
 * Assemble the consumer files for a resolved stack. Pure given the content tree.
 *
 * `docsRef` is the git ref every guide link in the shipped prose points at (default
 * `main`, which is what the content tree is authored with). The scaffolder passes the tag
 * of the running release (`docsRefForVersion`), so the links an agent follows are the
 * guides of the version that wrote them and do not move after the cut.
 *
 * `skillsDir` is where the skills install (default {@link DEFAULT_SKILLS_DIR}); the always-on
 * text names it, so an assistant that does not load skills can open them by path.
 */
export function assemble(opts: { contentRoot: string; stack: Stack; docsRef?: string; skillsDir?: string }): AssembledFile[] {
  const { contentRoot, stack } = opts;
  const docsRef = opts.docsRef ?? "main";
  const skillsDir = normalizeSkillsDir(opts.skillsDir ?? DEFAULT_SKILLS_DIR);
  const out: AssembledFile[] = [];

  // 1. Always-on: one file, `.metaobjects/AGENTS.md`. Every assistant reads it through the root
  //    AGENTS.md or CLAUDE.md that `meta init` wires; a second identical `.metaobjects/CLAUDE.md`
  //    used to be written beside it, which nothing imported.
  const tpl = readFileSync(join(contentRoot, "templates", "always-on.md.mustache"), "utf8");
  const alwaysOn = applyTemplate(
    tpl,
    {
      stackLine: stackLine(stack),
      stackLoops: stackLoops(contentRoot, stack),
      verifySteps: verifySteps(contentRoot, stack),
      serviceSentence: serviceSentence(contentRoot, stack),
      requirementTestsStep: requirementTestsStep(contentRoot, stack),
      skillsDir,
    },
    // The reference migration helper's steps only for a project that chose a `meta migrate`
    // dialect; any other project migrates with its own tool.
    { migration: stack.migration },
  );
  out.push({ path: ALWAYS_ON_PATH, contents: alwaysOn });

  // 2. The per-change conformance check: the gate script and the review section, both rendered
  //    for this stack from the shared capability list (conformance.ts).
  const conformance = conformanceVars(contentRoot, stack);
  for (const [path, template] of [
    [CONFORMANCE_CHECK_PATH, CONFORMANCE_CHECK_TEMPLATE],
    [CONFORMANCE_REVIEW_PATH, CONFORMANCE_REVIEW_TEMPLATE],
  ] as const) {
    const t = readFileSync(join(contentRoot, "templates", template), "utf8");
    out.push({ path, contents: applyTemplate(t, conformance, {}) });
  }

  // 3. Skills: body + only the references whose token is in the stack.
  for (const skill of SKILL_NAMES) {
    const skillDir = join(contentRoot, "skills", skill);
    const body = readFileSync(join(skillDir, "SKILL.md"), "utf8");
    out.push({ path: `${skillsDir}/${skill}/SKILL.md`, contents: body });

    const refDir = join(skillDir, "references");
    if (existsSync(refDir) && statSync(refDir).isDirectory()) {
      // Stack-scoped: a language/framework fragment installs only when its
      // token is in the resolved stack (Stack.tokens = servers ∪ clients ∪ {migration}). Non-scoped fragments (e.g. capability-checklist) are
      // universal and always install. Keeps each skill's references/ to what the
      // project actually uses, so the SKILL.md "read every references/*.md" footer
      // stays accurate.
      const refs = readdirSync(refDir)
        .filter((f) => f.endsWith(".md"))
        .map((f) => f.replace(/\.md$/, ""))
        .sort();
      for (const token of refs) {
        const scope = fragmentScope(token);
        if (scope !== undefined && !stack.tokens.has(scope)) continue;
        out.push({
          path: `${skillsDir}/${skill}/references/${token}.md`,
          contents: readFileSync(join(refDir, `${token}.md`), "utf8"),
        });
      }
    }
  }

  // Stable order: by path.
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out.map((f) => ({ ...f, contents: pinDocsRefs(withoutBlockMarkers(f.contents), docsRef) }));
}
