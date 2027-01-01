/**
 * Zero-dependency record codec generator (`recordCodecFile()`, stable name `record-codec`)
 * shipped in `@metaobjectsdev/pack-files` (ADR-0069).
 *
 * Writes, per selected object, `<Name>.codec.ts` with typed `decode<Name>` / `encode<Name>`
 * honoring `@fileKey`, `@fileFormat`, `@fileListFormat` and the optional `keys` casing rule
 * (plus `parse<Name>KeyValue` / `format<Name>KeyValue` for scalar / scalar-array objects),
 * and one shared `_codec.ts` helper with `decodeLines`.
 *
 * Emitted files import nothing outside their own sibling modules (no Zod, no MetaObjects runtime).
 */
import type { MetaField, MetaObject } from "@metaobjectsdev/metadata";
import { DEFAULT_OUTPUT_LAYOUT, selectedEntities, type EmittedFile, type GenContext, type Generator } from "@metaobjectsdev/codegen-ts/engine";
import type { FileKeyStyle } from "./constants.js";
import {
  RECORD_CODEC_RUNTIME_FILE,
  recordCodecObjects,
  recordCodecPath,
  renderCodecRuntime,
  renderRecordCodec,
} from "./record-codec-emit.js";

const GENERATOR_NAME = "record-codec";

export interface RecordCodecFileOptions {
  /** Narrow which objects get a codec. Referenced objects and TPH subtypes of a kept base stay. */
  readonly filter?: (obj: MetaObject) => boolean;
  /** Named output target: the files land under its outDir. */
  readonly target?: string;
  /**
   * Default file key casing when a field does not declare `@fileKey`.
   * `"literal"` (default), `"snake_case"`, `"kebab-case"`, `"upper_snake"`, `"pascal"`,
   * or a custom function `(field, obj) => string`. `@fileKey` always wins.
   */
  readonly keys?: FileKeyStyle | ((field: MetaField, obj: MetaObject) => string);
  /**
   * How to handle database-generated primary keys.
   * `"include"` (default): include all primary identity fields in the codec.
   * `"omit"`: exclude a primary key the database makes (`generation: increment` or `uuid`) from the codec.
   */
  readonly databaseKeys?: "include" | "omit";
  /**
   * How to handle optional fields without defaults.
   * `"null"` (default): type as `T | null`, decode absent values to `null`, encode as `null`.
   * `"omit"`: type as `name?: T`, leave absent values out on decode and encode; `rewrite<Name>` clears with `null`.
   */
  readonly optionalFields?: "null" | "omit";
}

function generateRecordCodecs(ctx: GenContext, options: RecordCodecFileOptions): EmittedFile[] {
  const root = ctx.loadedRoot;
  const objects = recordCodecObjects(selectedEntities(ctx), root);
  if (objects.length === 0) return [];
  const layout = ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
  const extStyle = ctx.renderContext?.extStyle ?? ctx.config.extStyle ?? "js";
  return [
    { path: RECORD_CODEC_RUNTIME_FILE, content: renderCodecRuntime() },
    ...objects.map((obj) => ({
      path: recordCodecPath(layout, obj),
      content: renderRecordCodec(obj, root, layout, extStyle, options.keys, options),
    })),
  ];
}

/** Zero-dependency TypeScript record codecs (`decode`, `encode`, `decodeLines`, and `key=value`). */
export function recordCodecFile(options: RecordCodecFileOptions = {}): Generator {
  const generator: Generator = {
    name: GENERATOR_NAME,
    generate: (ctx) => generateRecordCodecs(ctx, options),
  };
  if (options.filter !== undefined) generator.filter = options.filter;
  if (options.target !== undefined) generator.target = options.target;
  return generator;
}
