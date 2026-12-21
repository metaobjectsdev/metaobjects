/**
 * @metaobjectsdev/pack-files — the files pack (ADR-0069): per-field file naming (`@fileKey`),
 * value formats (`@fileFormat`, `@fileListFormat`), and zero-dependency TypeScript record codecs.
 *
 *   import { filesProvider, recordCodecFile } from "@metaobjectsdev/pack-files";
 *   export default defineConfig({ providers: [filesProvider], generators: [recordCodecFile()] });
 */
export { filesProvider, filesProvider as provider } from "./provider.js";
export * from "./constants.js";
export {
  FilesCodecError,
  RECORD_CODEC_RUNTIME_FILE,
  RECORD_CODEC_SUFFIX,
  isKeyValueEligible,
  recordCodecObjects,
  recordCodecPath,
  renderCodecRuntime,
  renderRecordCodec,
  resolveFileKey,
  type FileKeyResolver,
} from "./record-codec-emit.js";
export { recordCodecFile, type RecordCodecFileOptions } from "./record-codec-file.js";
