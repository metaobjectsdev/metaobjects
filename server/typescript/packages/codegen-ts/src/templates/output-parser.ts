// server/typescript/packages/codegen-ts/src/templates/output-parser.ts
//
// Per-template renderer for template.output codegen. Walks the @payloadRef's
// value-object into a Zod schema and emits a dual-API parser (parse + safeParse)
// alongside the schema, plus (for json/xml outputs) a single tolerant
// loader-delegating `extractLenient<Name>WithLoader(root, text)` that delegates to
// the metadata-driven runtime extract. ADR-0056: the strict parse returns the
// `@responseRef` value object's OWN interface, imported from the module entityFile()
// declares it in — this file declares no strict type of its own, so wire entityFile()
// in the same run. The Zod schema is the reply's wire VALIDATOR; `tsc` checks its output
// is assignable to that interface.

import { CodegenError } from "../errors.js";
import {
  type MetaData,
  TYPE_FIELD,
  TYPE_TEMPLATE,
  TEMPLATE_SUBTYPE_PROMPT,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_ENUM,
  FIELD_ATTR_OBJECT_REF,
  TEMPLATE_ATTR_RESPONSE_REF,
  VALIDATOR_SUBTYPE_ARRAY,
  RESPONSE_FORMAT_XML,
  isMetaObject,
  refTarget,
} from "@metaobjectsdev/metadata";
import type { MetaField } from "@metaobjectsdev/metadata";
import { enumValues } from "../enum-meta.js";
import { zodEnumExpr } from "./zod-enum.js";
import { ZOD_DURATION_EXPR } from "./duration-wire-helper.js";
import { templateSymbolBase } from "../naming.js";
import { responseShape } from "./find-inbound.js";
import { isRequired } from "./fr010-field-mapping.js";
import {
  writeNestedMirrorInterfaces,
  writeNestedMappers,
  mirrorName,
  mapperName,
  writeDelegateHelpers,
  usedHelpers,
  hasNested,
} from "./extract-delegate-emitter.js";
import type { RenderContext } from "../render-context.js";
import { JSON_NAMES_MODULE, templateJsonNames } from "./json-names.js";
import { emittedVoName, useValueObjectType, valueObjectImport } from "./value-object-import.js";
import type { CodeWriter } from "../writer/code-writer.js";
import { TsWriter } from "../writer/ts-writer.js";

/**
 * A Zod expression for the strict schema: a one-line expression, or an object schema whose
 * fields the writer prints one per line between `open` (`z.object({`, possibly wrapped as
 * `z.array(z.object({`) and `close` (`})`, plus whatever the wrapping appends).
 */
type ZodExpr = string | { readonly open: string; readonly fields: readonly (readonly [string, ZodExpr])[]; readonly close: string };

/** `e` wrapped: `before` + e + `after`, keeping an object schema's fields on their own lines. */
function wrapZod(e: ZodExpr, before: string, after: string): ZodExpr {
  return typeof e === "string" ? `${before}${e}${after}` : { open: before + e.open, fields: e.fields, close: e.close + after };
}

/** Write `lead` + `e` + `trail`: one line, or an object schema opened, its fields, and closed. */
function writeZod(w: CodeWriter, lead: string, e: ZodExpr, trail: string): void {
  if (typeof e === "string") {
    w.line(lead, e, trail);
  } else if (e.fields.length === 0) {
    w.line(lead, e.open, e.close, trail);
  } else {
    w.open(lead, e.open);
    for (const [name, fe] of e.fields) writeZod(w, `${name}: `, fe, ",");
    w.close(e.close, trail);
  }
}

/**
 * Wire-shape validators per field subtype, for a JSON reply from a model.
 *
 * This map used to hold only the nine entries above `uuid`, so EVERY other subtype fell
 * through the `?? "z.unknown()"` below — enum, uuid, date, time, timestamp, decimal,
 * currency, uri and inet. `z.unknown()` accepts anything, including `null` on a `@required`
 * field, so a declared response payload of eleven fields validated three of them. It
 * mapped `class`, `short` and `byte` — the three subtypes this project CUT as
 * non-functional registration-only stubs — while missing `currency` and `uuid`, which are
 * exactly where a hallucinated value costs money or corrupts an identifier.
 *
 * The inversion is what makes it serious: validation was strongest on the payload we
 * control and absent on the reply we do not, in the tier whose entire name is
 * parser-on-receipt. The tolerant extractor in this same generated file reads the live
 * metadata and DOES reject a non-member; so did Python's `FieldSpec.enum_field`. Only this
 * strict path — the one called `parse<Name>`, documented `@throws on validation failure`,
 * and the first one an adopter reaches for — threw the domain away.
 *
 * Temporal and numeric subtypes stay STRING-shaped on the wire deliberately: these
 * validate raw JSON, where a timestamp is an ISO string and a decimal is a string to
 * avoid float loss (the same reasoning as `zod-validators.ts`'s `z.coerce.date()` note).
 * Coercion into native types is the caller's job, after the shape is known good.
 */
const SCALAR_ZOD: Record<string, string> = {
  string: "z.string()",
  class: "z.string()",
  int: "z.number().int()",
  short: "z.number().int()",
  byte: "z.number().int()",
  long: "z.number().int()",
  double: "z.number()",
  float: "z.number()",
  boolean: "z.boolean()",
  uuid: "z.string().uuid()",
  date: "z.string()",
  time: "z.string()",
  timestamp: "z.string()",
  // A decimal crosses the wire as a string precisely so it does not become a float;
  // accepting a number here would re-admit the loss the subtype exists to prevent.
  decimal: "z.string()",
  // Integer minor units — the wire contract every port shares. Never a float.
  currency: "z.number().int()",
  uri: "z.string()",
  inet: "z.string()",
  // An ISO-8601 duration string, in the accepted form (no years or months).
  duration: ZOD_DURATION_EXPR,
};

// ADR-0039: resolving — root has no super (children()==ownChildren()); a top-level object/template may itself extend, so resolve rather than work-by-accident.
function findTemplate(root: MetaData, name: string): MetaData | undefined {
  return root.children().find((c) => c.type === TYPE_TEMPLATE && c.name === name);
}

/** Render the Zod expression for a single field; recurses on @objectRef.
 *
 * Optionality comes from `@required`, via the SAME `isRequired` predicate the
 * tolerant tier uses — so the two tiers in this file cannot disagree about what
 * the contract is. They used to: this schema emitted every field as mandatory
 * and never read `@required`, so `parse<Name>` threw on a reply that correctly
 * omitted a declared-optional field, while the tolerant extract accepted it.
 *
 * Every other port reuses the payload VO, which #309 made `@required`-correct.
 * TypeScript re-derives its schema inline here, which is how it drifted — the
 * same "payload tier disagrees with the rest of the toolchain" shape ADR-0052
 * came out of.
 */
function fieldZod(field: MetaData, root: MetaData, seen: ReadonlySet<string>): ZodExpr {
  // isArray is a native (reserved) property on MetaData, not an attr.
  const isArray = field.resolvedIsArray();
  let base: ZodExpr;
  if (field.subType === FIELD_SUBTYPE_OBJECT) {
    // ADR-0059 R7: the VO the loader bound for @objectRef, resolved where it was declared.
    const inner = refTarget(field, FIELD_ATTR_OBJECT_REF);
    if (inner === undefined || seen.has(inner.resolutionKey())) {
      // Unresolvable, or a cycle guard — emit unknown for self-references (rare; lazy
      // schemas not in scope for v1).
      base = "z.unknown()";
    } else {
      base = objectSchema(inner, root, new Set(seen).add(inner.resolutionKey()));
    }
  } else if (field.subType === FIELD_SUBTYPE_ENUM) {
    // The members are declared, resolving (so an `extends`-inherited @values is seen),
    // and already reachable — the send-side type in prompts.ts is built from them. The
    // one closed domain in an untrusted reply is the one worth checking hardest.
    const values = enumValues(field as MetaField);
    base = values !== undefined && values.length > 0 ? zodEnumExpr(values) : "z.unknown()";
  } else {
    base = SCALAR_ZOD[field.subType] ?? "z.unknown()";
  }
  // validator.array bounds the element count. This is the STRICT tier, so a reply outside
  // them fails, as it does under the extract engine's STRICT tolerance.
  const bounds = isArray
    ? (field as MetaField).validators().find((v) => v.subType === VALIDATOR_SUBTYPE_ARRAY)
    : undefined;
  const count = `${bounds?.min !== undefined ? `.min(${bounds.min})` : ""}${bounds?.max !== undefined ? `.max(${bounds.max})` : ""}`;
  const shaped = isArray ? wrapZod(base, "z.array(", `)${count}`) : base;
  // `.optional()` wraps the ARRAY, not its element: an absent list and a list of
  // absent things are different claims.
  return isRequired(field) ? shaped : wrapZod(shaped, "", ".optional()");
}

/** The `z.object({ ... })` schema for an object.value node, one entry per field. */
function objectSchema(vo: MetaData, root: MetaData, seen: ReadonlySet<string>): ZodExpr {
  const fields = vo.children().filter((c) => c.type === TYPE_FIELD);
  return { open: "z.object({", fields: fields.map((f) => [f.name, fieldZod(f, root, seen)] as const), close: "})" };
}

/**
 * Render the full response-parser file for one responding `template.prompt`.
 * Throws if the template isn't found, isn't a template.prompt, or its
 * @responseRef is missing / doesn't resolve to an object.value.
 *
 * ADR-0052: the shape parsed INTO is `@responseRef`, not `@payloadRef` —
 * `@payloadRef` types the REQUEST rendered outbound, which is the distinction the
 * trace helper has always drawn ("@responseRef types the result; @payloadRef types
 * the request") and the inbound tier used to ignore.
 */
export function renderOutputParser(
  root: MetaData,
  templateName: string,
  ctx?: RenderContext,
  /** Where this parser is written, relative to its target root — locates the response value
   *  object's own module (ADR-0056). */
  outPath = `${templateName}.response.ts`,
): string {
  const tmpl = findTemplate(root, templateName);
  if (!tmpl) {
    throw new CodegenError(`template "${templateName}" not found in metadata root`);
  }
  if (tmpl.subType !== TEMPLATE_SUBTYPE_PROMPT) {
    throw new CodegenError(`template "${templateName}" is not a template.prompt (got subtype "${tmpl.subType}")`);
  }
  const shape = responseShape(root, tmpl);
  if (!shape) {
    // ADR-0039: resolving — @responseRef may be inherited via extends.
    const declared = tmpl.attr(TEMPLATE_ATTR_RESPONSE_REF);
    throw new CodegenError(
      typeof declared === "string"
        ? `template "${templateName}" @responseRef "${declared}" not found in metadata root`
        : `template "${templateName}" missing @responseRef`,
    );
  }
  const { vo } = shape;

  const schema = objectSchema(vo, root, new Set([vo.resolutionKey()]));
  // One base for every symbol in this file, shared with promptRender()'s handle — the
  // three template emitters used to spell the same node three ways (see naming.ts).
  const base = templateSymbolBase(templateName);
  const schemaName = `${base}Schema`;
  // ADR-0056: the strict parse returns the @responseRef value object's OWN interface (declared by
  // entityFile()). The wire schema below validates the reply; the interface types it. `tsc` checks
  // the schema's output is assignable to the interface, so the two cannot drift silently.
  const dataImport = valueObjectImport(ctx, vo, outPath);
  const errorName = `${base}ValidationError`;
  const parseName = `parse${base}`;
  const safeParseName = `safeParse${base}`;
  const extractLenientWithName = `extractLenient${base}WithLoader`;

  // FR-010: emit the tolerant extract() API alongside the strict Zod parser.
  //
  // ADR-0052/0053: a declared @responseRef ALWAYS gets the tolerant path, and the
  // syntax comes from @responseFormat (json|xml, default json) — never from
  // @format, which is the syntax of the rendered prompt BODY. The old json/xml
  // gate on @format is what made a text-bodied prompt with a JSON reply emit a
  // strict parser and no extract at all.
  const format = shape.format;

  // The strict Zod tier is JSON-ONLY, by construction.
  //
  // Its body is `Schema.parse(JSON.parse(text))`, and there is no XML equivalent to
  // generate. Not because no XML reader exists — `render/src/extract/
  // xml-forgiving-reader.ts` ships one — but because that reader is FORGIVING by
  // design, and strict all-or-nothing semantics layered over a repairing parser is
  // incoherent: it would throw or accept based on how much repair happened, which
  // is not a contract anyone can reason about. The JS runtime's `JSON.parse` is an
  // exact parser, which is what makes the strict tier meaningful for JSON and only
  // for JSON. Before this, an XML template got `JSON.parse` anyway — a generated
  // function that could never work.
  //
  // So an XML reply gets the tolerant extract and nothing else. Its typed shape is
  // `<Name>Extracted` — a nullable mirror, which is the honest type for a
  // best-effort parse of model output.
  const emitStrict = format !== RESPONSE_FORMAT_XML;

  const w = new TsWriter();
  // Render-package imports the (single, loader-delegating) extract block needs. Kept minimal so
  // the file has no unused imports (tsc noUnusedLocals-safe). `zod` and the response value
  // object are imported only when the strict tier is emitted — an XML reply's file would
  // otherwise carry unused imports.
  const RENDER = "@metaobjectsdev/render";
  const formatName = w.use("Format", RENDER);
  const extractOptions = w.useType("ExtractOptions", RENDER);
  const extractionResult = w.useType("ExtractionResult", RENDER);
  if (emitStrict) {
    const z = w.use("z", "zod");
    const dataName = useValueObjectType(w, dataImport);
    // The reply has the JSON names; the schema and the type have the field names (ADR-0079).
    const names = isMetaObject(vo) ? templateJsonNames(w, ctx, vo, outPath) : undefined;
    const inbound = (json: string): string => (names === undefined ? json : `${w.use("fromJson", JSON_NAMES_MODULE)}(${names}, ${json})`);
    const error = names === undefined
      ? "result.error"
      : `new ${z}.ZodError(${w.use("issuesToJson", JSON_NAMES_MODULE)}(${names}, result.error.issues))`;
    writeZod(w, `const ${schemaName} = `, schema, ";");
    w.blank().line(`export type ${errorName} = ${z}.ZodError;`);
    w.blank().text(`
      /**
       * Parse an LLM response into a typed ${dataName}. The reply must BE the JSON document (a
       * structured-output / JSON-mode reply); prose or a code fence around it fails. For a raw
       * model reply use \`${extractLenientWithName}\`.
       * @throws ZodError on validation failure.
       */
    `);
    w.block(`export function ${parseName}(text: string): ${dataName} {`, () => {
      if (names === undefined) {
        w.line(`return ${schemaName}.parse(JSON.parse(text));`);
        return;
      }
      w.line(`const result = ${schemaName}.safeParse(${inbound("JSON.parse(text)")});`);
      w.line(`if (!result.success) throw ${error};`);
      w.line("return result.data;");
    });
    w.blank().text(`
      /**
       * Parse an LLM response with explicit error handling (Result-style).
       * Does not throw on validation failure.
       */
      export function ${safeParseName}(
        text: string,
      ): { success: true; data: ${dataName} } | { success: false; error: ${errorName} } {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch (err) {
          return {
            success: false,
            error: new ${z}.ZodError([{ code: "custom", path: [], message: \`invalid JSON: \${(err as Error).message}\` }]),
          };
        }
        const result = ${schemaName}.safeParse(${inbound("parsed")});
        return result.success
          ? { success: true, data: result.data }
          : { success: false, error: ${error} };
      }
    `);
  }

  // ---- FR-010 tolerant extract block ----
  // Unconditional since ADR-0052: a declared @responseRef IS the request for the
  // tolerant path, and @responseFormat is a closed json|xml set, so there is no
  // longer a third case to gate on.
  // ADR-0056: the mirror is named for the value object, like every nested one.
  const extractedName = mirrorName(vo, ctx);
  const payloadFqnConst = `${templateName.toUpperCase()}_PAYLOAD_NAME`;
  const formatEnum = `${formatName}.${format === RESPONSE_FORMAT_XML ? "XML" : "JSON"}`;

  // The nullable mirror is the return shape of the delegating extract. Use the nested-aware
  // emitter so the mirror's nested-object / array-of-object components are typed (not
  // `unknown`), and so a mirror interface is emitted for every reachable nested value-object.
  // ADR-0044/#228: `ctx` qualifies a mirror's name when its VO's bare short name collides across
  // packages, matching the entity-domain emitted name (e.g. `AcmeAlphaNoteExtracted`).
  // (Written below, by writeNestedMirrorInterfaces.)

  // ---- Runtime-delegating extract (the single metadata-driven extract path) ----
  // Resolves this payload's MetaObject from a loaded MetaRoot by its baked simple name and
  // delegates to extractObject() in @metaobjectsdev/runtime-ts, which assembles the FULL nested
  // object graph reflection-free by reading the live metadata directly. The assembled ValueObject
  // graph is then mapped into the typed nullable mirror graph by the generated from<VO>Extracted
  // mappers. Codegen-wrapping-runtime (a generated DAO calling the dynamic-metadata runtime).
  //
  // The baked PAYLOAD_NAME is normally the resolved payload VO's SIMPLE name (root.findObject
  // matches on the object's `name`, not its FQN). The root mapper is named for the TEMPLATE (so
  // it returns the canonically-named `<Template>Extracted` mirror); nested mappers use their VO
  // names (via the entity-domain name map, so they agree with the imported mirror types above).
  //
  // ADR-0044/#228 — `root.findObject()` (MetaRoot's public runtime API) is a BARE-name-only,
  // first-match lookup with no package awareness. If THIS PAYLOAD's own bare name collides with
  // a same-short-name object elsewhere in the model (the signal the local name already carries:
  // `emittedVoName(ctx, vo)` diverges from the bare name), a bare lookup could
  // silently resolve to the WRONG package's object at runtime (load-order-dependent — the exact
  // hazard class ADR-0042 closed everywhere else). When it does collide, bake the FQN
  // (`resolutionKey()`) instead and resolve it via the SAME canonical ADR-0042 `resolveObjectRef`
  // this file's own build-time `findObject()` wraps (FQN-exact, load-order-independent). A
  // non-colliding payload keeps the bare name + `root.findObject()` path — byte-identical to
  // pre-#228 output.
  const payloadName = vo.name;
  const emittedPayloadName = emittedVoName(ctx, vo);
  const payloadNameCollides = emittedPayloadName !== payloadName;
  const bakedPayloadName = payloadNameCollides ? vo.resolutionKey() : payloadName;
  const rootMapper = mapperName(vo, ctx);
  void hasNested;
  // The delegating overload needs runtime-ts (extractObject) + the MetaRoot type from metadata
  // (+ resolveObjectRef, ADR-0044/#228, only when this payload's own bare name collides).
  const metaRoot = w.useType("MetaRoot", "@metaobjectsdev/metadata");
  const extractObject = w.use("extractObject", "@metaobjectsdev/runtime-ts");
  const lookupExpr = payloadNameCollides
    ? `${w.use("resolveObjectRef", "@metaobjectsdev/metadata")}(root, ${payloadFqnConst}, "").node`
    : `root.findObject(${payloadFqnConst})`;
  w.blank().doc(
    `Payload value-object name this parser extracts — resolved against a loaded MetaRoot at runtime.${
      payloadNameCollides
        ? " ADR-0042 FQN (this payload's bare name collides with a same-short-name value object elsewhere in the run)."
        : ""
    }`,
  );
  w.line(`export const ${payloadFqnConst} = ${JSON.stringify(bakedPayloadName)};`);
  writeNestedMirrorInterfaces(w, vo, root, ctx);
  writeNestedMappers(w, vo, root, ctx);
  writeDelegateHelpers(w, usedHelpers(vo, root));
  w.blank().text(`
    /**
     * Runtime-delegating tolerant best-effort extraction for a RAW model reply (prose, code
     * fences, a truncated or mis-typed field): a bad reply never throws — each field is classified
     * in \`report\` and \`data\` carries what was recovered (\`orThrow\` from the render package
     * makes a lost @required field an error). Throws only when \`root\` does not declare the payload
     * value object — a setup error, not a reply error. FULLY populates
     * nested-object and array-of-object components by delegating to the metadata-driven runtime
     * \`extractObject\` (which assembles the whole graph reflection-free via the Phase A object
     * model, reading the live metadata directly), then maps the assembled graph into the typed
     * \`${extractedName}\` mirror.
     *
     * @param root a loaded MetaRoot (e.g. \`(await new MetaDataLoader().load(...)).root\`) that declares
     *             the \`${payloadName}\` value-object.
     */
    export function ${extractLenientWithName}(
      root: ${metaRoot},
      text: string,
      opts?: Partial<${extractOptions}> | null,
    ): ${extractionResult}<${extractedName}> {
      const mo = ${lookupExpr};
      if (mo === undefined) {
        throw new Error(\`${extractLenientWithName}: payload "\${${payloadFqnConst}}" not found in the supplied MetaRoot\`);
      }
      const outcome = ${extractObject}(mo, text, ${formatEnum}, opts);
      return { data: ${rootMapper}(outcome.data), report: outcome.report };
    }
  `);
  return w.toString();
}
