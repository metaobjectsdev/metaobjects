// #357 — `meta types` is the vocabulary search the generated `.metaobjects/AGENTS.md` and
// the `metaobjects-authoring` skill both make STEP 1 of the authoring procedure, on the
// reasoning that you must search the vocabulary before concluding something cannot be
// expressed. It under-reported the registry two ways at once, so following the documented
// procedure produced a confidently wrong answer:
//
//   1. It read `buildRegistryManifest`, whose job is the byte-gated FIVE-PORT contract.
//      That deliberately carves out the 13 TS-web-presentation `view.*` controls (B-2),
//      which stay REGISTERED in TypeScript. So 9 of 10 authorable view subtypes reported
//      exactly as a genuine typo does: `meta types view.text` → "No vocabulary matches".
//   2. It composed the registry with `registerCoreTypes` alone rather than
//      `composeRegistry(coreProviders)`, so every attr the db / ui-web / documentation
//      providers register was invisible — `field.string` with 6 attrs instead of 16, and
//      NO commonAttrs at all, which is why `meta types title` found nothing for the very
//      attr #353 should have been answered with.
//
// These assert the tool's ANSWER, not its internals: each is a question an author asks.

import { describe, test, expect, spyOn } from "bun:test";
import { typesCommand } from "../src/commands/types.js";
import { decode } from "@toon-format/toon";

/** Run `meta types ...`, expecting a non-zero exit, and return what it printed to stderr. */
async function runExpectingUsageError(args: string[]): Promise<number> {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    return await typesCommand(args);
  } finally {
    spy.mockRestore();
  }
}

/** Run `meta types ...` and return everything it printed to stdout. */
async function run(args: string[]): Promise<string> {
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    lines.push(a.map(String).join(" "));
  });
  try {
    expect(await typesCommand(args)).toBe(0);
  } finally {
    spy.mockRestore();
  }
  return lines.join("\n");
}

describe("#357 every registered view subtype is findable", () => {
  test("a named lookup of a TS-only control resolves", async () => {
    // The issue's headline repro: this printed "No vocabulary matches \"view.text\"".
    const out = await run(["view.text"]);
    expect(out).toContain("view.text");
    expect(out).not.toContain("No vocabulary matches");
  });

  test("listing the type reports all 15 registered subtypes, not 2", async () => {
    const out = await run(["--type", "view", "--kind", "subtype", "--limit", "0"]);
    for (const sub of [
      "base", "text", "textarea", "date", "month", "hotlink", "dropdown", "radio",
      "checkbox", "number", "password", "hidden", "web", "currency", "image",
    ]) {
      expect(out).toContain(`view.${sub}`);
    }
    expect(out).toContain("15 matches.");
  });

  test("a control the loader rejects is still reported missing", async () => {
    // The fix must not make the tool answer "yes" to everything: an unregistered
    // subtype has to stay indistinguishable from a typo, because it IS one.
    expect(await run(["view.bogusxyz"])).toContain("No vocabulary matches");
  });

  test("kind-1 vocabulary is marked as pending elsewhere, not as outside the contract", async () => {
    const out = await run(["--type", "view", "--kind", "subtype", "--limit", "0"]);
    // The generic controls are language-specific (the TypeScript client tier acts on them).
    expect(out).toMatch(/view\.text .*\[ts-only\]/);
    const origin = await run(["origin.function", "--limit", "0"]);
    // Cross-port, implemented so far in C#, Python and TypeScript.
    expect(origin).toMatch(/origin\.function .*\[csharp\+python\+ts; pending elsewhere\]/);
    expect(out).not.toMatch(/view\.currency .*pending elsewhere/);
    expect(out).toContain("every port loads and type-checks it, the others do not act on it yet");
    expect(out).not.toContain("does not carry it");
  });

  test("a type's shared root is marked, so the concrete list is not mistaken for it", async () => {
    expect(await run(["--type", "view", "--kind", "subtype", "--limit", "0"]))
      .toMatch(/view\.base .*\[base\]/);
  });
});

describe("#357 the registry is COMPOSED, so attrs are not missing", () => {
  test("a db-provider attr on a core type is findable", async () => {
    // @filterable/@column are registered by the db provider onto field.*; with only
    // registerCoreTypes they did not exist as far as this command was concerned.
    const out = await run(["field.string", "--limit", "0"]);
    expect(out).toContain("@filterable");
    expect(out).toContain("@column");
    expect(out).toContain("@dbColumnType");
  });

  test("a ui-web-provider attr is findable", async () => {
    expect(await run(["view.textarea", "--limit", "0"])).toContain("@rows");
  });

  test("@title — the attr #353 should have found — is findable by name", async () => {
    const out = await run(["title"]);
    expect(out).toContain("@title");
    expect(out).not.toContain("No vocabulary matches");
  });

  test("a common attr is not hidden by a --type scope", async () => {
    // @title is accepted on every node, so scoping to one type must not exclude it.
    expect(await run(["--type", "view", "title"])).toContain("@title");
  });

  test("reserved structural keys are NOT offered as attrs", async () => {
    // `isArray`/`extends` are bare structural keys; `@`-prefixing one is ERR_RESERVED_ATTR,
    // so listing them would teach metadata the loader rejects.
    const out = await run(["--kind", "attr", "--limit", "0", "isArray"]);
    expect(out).toContain("No vocabulary matches");
  });
});

describe("meta types reports the composition the loader actually uses", () => {
  // The tool's whole claim is "what this prints is what the loader accepts". It composed
  // `[...coreProviders]` — which is what `defaultLoadMemoryProviders` happens to EQUAL
  // today, so the claim held by coincidence, and the gate that pins the default composition
  // against the canonical manifest had no jurisdiction here. Add or drop a provider in the
  // default set and this command would print a vocabulary the loader does not accept, with
  // nothing failing anywhere.
  //
  // Asserted on the ANSWER, like every other test in this file: the set of subtypes the
  // command reports must be exactly the set the default composition registers.
  test("its subtype set is exactly the default composition's", async () => {
    const { composeRegistry, buildVocabularyCatalog } = await import("@metaobjectsdev/metadata");
    const { defaultLoadMemoryProviders } = await import("@metaobjectsdev/sdk");

    const expected = buildVocabularyCatalog(
      composeRegistry([...defaultLoadMemoryProviders], { validate: true }),
    ).types.map((t) => `${t.type}.${t.subType}`).sort();

    const calls: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      calls.push(a.map(String).join(" "));
    });
    let doc: { matches?: Array<{ kind: string; name: string }> };
    try {
      expect(await typesCommand(["--kind", "subtype", "--limit", "0"], "json")).toBe(0);
      expect(calls).toHaveLength(1);
      doc = JSON.parse(calls[0] as string);
    } finally {
      spy.mockRestore();
    }

    const reported = (doc.matches ?? [])
      .filter((m) => m.kind === "subtype")
      .map((m) => m.name)
      .sort();

    expect(reported.length).toBeGreaterThan(0);
    expect(reported).toEqual(expected);
  });
});

describe("the help describes flags the CLI actually accepts", () => {
  test("--json is neither advertised nor accepted", async () => {
    // It was advertised twice while the CLI refused it: `--format` is validated once,
    // globally, and a bare `--json` is rejected before a command sees its args, so the
    // branch behind the flag was unreachable and the help described a usage error.
    const help = await run(["--help"]);
    expect(help).not.toContain("--json");
    expect(await runExpectingUsageError(["--json"])).toBe(2);
  });

  test("every flag the help lists is accepted", async () => {
    const help = await run(["--help"]);
    const advertised = [...help.matchAll(/^ {2}(--[a-z-]+)/gm)].map((m) => m[1] as string);
    expect(advertised.length).toBeGreaterThan(4);
    for (const flag of advertised) {
      // Each value-taking flag gets a valid value of its own kind; `--limit 1` also keeps
      // this from dumping the whole registry to stdout on every run.
      const value = flag === "--limit" ? "1" : flag === "--type" ? "view" : "subtype";
      const args = ["--kind", "--type", "--limit"].includes(flag) ? [flag, value] : [flag];
      expect(await typesCommand(flag === "--help" ? ["--help"] : args)).toBe(0);
    }
  });
});

// `meta types` is the vocabulary search an agent is told to run FIRST, and it printed only
// human text — so the one caller the command was designed for had to scrape padded columns,
// a legend and an "N of M shown" footer to find out whether `@intValueMap` exists. It now
// honors the global `--format`, and the contract that makes that worth anything is stdout
// PURITY: one document, nothing else, or `| jq` dies on the sentence in front of it.
describe("meta types --format", () => {
  /** Every console.log call `meta types` made, as separate entries. */
  async function stdoutCalls(args: string[], fmt?: "json" | "toon" | "text"): Promise<string[]> {
    const calls: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      calls.push(a.map(String).join(" "));
    });
    try {
      expect(await typesCommand(args, fmt)).toBe(0);
    } finally {
      spy.mockRestore();
    }
    return calls;
  }

  async function json(args: string[]): Promise<any> {
    const calls = await stdoutCalls(args, "json");
    // ONE document. A legend line, a count footer or a "no matches" hint alongside it is
    // the defect: each is a second thing on stdout, and none of them is JSON.
    expect(calls).toHaveLength(1);
    return JSON.parse(calls[0] as string);
  }

  test("the default is TEXT, not the TTY-aware global default", async () => {
    // Deliberately unlike gen/verify/migrate, which default to TOON off a TTY. This
    // command's text output is ALREADY the agent-tuned rendering, and every existing
    // scripted caller pipes it — flipping the default would silently break all of them.
    const calls = await stdoutCalls(["view.text"]);
    expect(calls.join("\n")).toContain("view.text");
    expect(() => JSON.parse(calls.join("\n"))).toThrow();
  });

  test("json emits one document whose matches carry the whole record", async () => {
    const doc = await json(["view.textarea", "--limit", "0"]);
    expect(doc.total).toBeGreaterThan(0);
    const subtype = doc.matches.find((m: any) => m.name === "view.textarea");
    expect(subtype.kind).toBe("subtype");
    expect(subtype.description.length).toBeGreaterThan(0);
    // @rows is registered by the ui-web provider; its presence is what proves the
    // COMPOSED registry (#357) reaches the structured payload too.
    expect(subtype.attrs.map((a: any) => a.name)).toContain("rows");
  });

  test("the legend's markers become FIELDS, not text appended to a name", async () => {
    const doc = await json(["--type", "view", "--kind", "subtype", "--limit", "0"]);
    const byName = (n: string) => doc.matches.find((m: any) => m.name === n);
    // Language-specific: the TypeScript client tier acts on it, never pending elsewhere.
    expect(byName("view.text").implementedIn).toBeUndefined();
    expect(byName("view.text").ports).toEqual(["typescript"]);
    expect(byName("view.currency").implementedIn).toBeUndefined();
    expect(byName("view.base").sharedRoot).toBe(true);
    // `tsOnly` is deprecated: still emitted through 1.3.x, derived from implementedIn.
    expect(byName("view.text").tsOnly).toBe(true);
    expect(byName("view.currency").tsOnly).toBe(false);
    // And no row smuggles the text rendering's markers into its name.
    for (const m of doc.matches) expect(m.name).not.toContain("pending elsewhere");
  });

  test("kind-1 and kind-2 vocabulary are marked in text and carried in JSON", async () => {
    const text = await run(["object.entity", "--limit", "0"]);
    // @object is language-specific now (ports), so no row of the entity is marked pending.
    expect(text.split("\n").filter((l) => l.startsWith("object.entity") && l.includes("pending elsewhere"))).toEqual([]);
    expect(text).toContain("[java+kotlin]");
    expect(text).not.toContain("[java-only]");
    expect(text).not.toContain("[csharp-only]");
    expect(text).not.toContain("[ts-only]");
    const doc = await json(["object.entity", "--kind", "attr", "--limit", "0"]);
    const attr = (n: string) => doc.matches.find((m: any) => m.name === `object.entity @${n}`);
    expect(attr("object").implementedIn).toBeUndefined();
    expect(attr("object").ports).toEqual(["java", "kotlin"]);
    // Not a TypeScript-only attr, so the deprecated derived `tsOnly` is false.
    expect(attr("object").tsOnly).toBe(false);
    expect(attr("objectAdapter").ports).toEqual(["java", "kotlin"]);
    // Implemented in every port, so it carries no implementedIn.
    expect(attr("collectionName").implementedIn).toBeUndefined();
    // A view's attr inherits its type's kind-1 marking.
    const img = await json(["view.image", "--kind", "attr", "--limit", "0"]);
    expect(img.matches.find((m: any) => m.name === "view.image @accept").ports).toEqual(["typescript"]);
  });

  test("a closed-enum attr carries its allowed values", async () => {
    // The single most useful thing a structured answer can carry and a terse line cannot:
    // not just "@generation exists" but which values the loader accepts.
    const doc = await json(["identity.primary", "--limit", "0"]);
    const gen = doc.matches.find((m: any) => m.name === "identity.primary @generation");
    expect(gen.allowedValues).toContain("increment");
  });

  test("no match is an empty document, never a prose hint", async () => {
    const doc = await json(["view.bogusxyz"]);
    expect(doc.total).toBe(0);
    expect(doc.matches).toEqual([]);
  });

  test("--limit is a TEXT display cap and never truncates the payload", async () => {
    // The global --help promises exactly this for gen; it has to be true here too.
    const doc = await json(["--type", "view", "--kind", "subtype", "--limit", "2"]);
    expect(doc.total).toBe(15);
    expect(doc.matches).toHaveLength(15);
  });

  test("--detail is a TEXT flag too: the payload always carries the full record", async () => {
    const terse = await json(["view.month"]);
    const detail = await json(["view.month", "--detail"]);
    expect(terse).toEqual(detail);
  });

  test("--no-headers is a TEXT flag: it cannot change the document", async () => {
    expect(await json(["view.month"])).toEqual(await json(["view.month", "--no-headers"]));
  });

  test("toon emits one decodable document with the same content", async () => {
    const calls = await stdoutCalls(["view.month"], "toon");
    expect(calls).toHaveLength(1);
    const doc = decode(calls[0] as string) as any;
    expect(doc.total).toBe(1);
  });

  test("a usage error is a structured refusal, not an empty stdout", async () => {
    const calls: string[] = [];
    const outSpy = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      calls.push(a.map(String).join(" "));
    });
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await typesCommand(["--nope"], "json")).toBe(2);
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0] as string).error).toContain("--nope");
  });

  test("--help stays human text in every format", async () => {
    // Help is prose by definition; rendering it as a JSON string would help nobody.
    const calls = await stdoutCalls(["--help"], "json");
    expect(calls.join("\n")).toContain("meta types [QUERY]");
  });
});

describe("--detail prints each attr once", () => {
  // A subtype's detail block already lists every @attr with its full description. The
  // same attrs also match the query as their own rows, and each used to print again as a
  // separate `(attr)` block with the identical text, so `field.string --detail` was about
  // twice its content (9.7KB). A cold agent that ran it for eleven types read 63KB.
  test("a subtype's attrs are not repeated as separate (attr) blocks", async () => {
    const out = await run(["field.string", "--detail"]);
    expect(out).toContain("field.string  (subtype)");
    expect(out).toContain("@maxLength  int");
    expect(out).not.toContain("field.string @maxLength  (attr)");
    expect(out.split("Maximum character length for string-typed fields").length - 1).toBe(1);
  });

  test("an attr asked for on its own still prints its block", async () => {
    const out = await run(["field.string @maxLength", "--detail"]);
    expect(out).toContain("field.string @maxLength  (attr)");
  });
});

describe("ADR-0062 every attribute names the provider that registered it", () => {
  test("--detail lists the owning provider beside each @attr", async () => {
    const out = await run(["field.string", "--detail"]);
    // @column is registered by the db provider onto a type the core provider owns.
    expect(out).toMatch(/@column .*\[metaobjects-db\]/);
  });

  test("the JSON answer carries `provider` on each attr", async () => {
    const calls: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      calls.push(a.map(String).join(" "));
    });
    try {
      expect(await typesCommand(["field.string", "--limit", "0"], "json")).toBe(0);
    } finally {
      spy.mockRestore();
    }
    const doc = JSON.parse(calls[0] as string) as { matches: { name: string; attrs?: { name: string; provider?: string }[] }[] };
    const subtype = doc.matches.find((m) => m.name === "field.string");
    expect(subtype?.attrs?.find((a) => a.name === "column")?.provider).toBe("metaobjects-db");
  });
});
