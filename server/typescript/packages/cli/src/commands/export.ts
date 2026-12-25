import { parseExportArgs } from "../lib/args.js";
import { log } from "../lib/log.js";
import { canonicalSerialize, canonicalSerializeEffective } from "@metaobjectsdev/metadata";
import { defaultLoadMemoryProviders, forgeTypesProvider } from "@metaobjectsdev/sdk";
import { describeError } from "../lib/error-text.js";
import { loadWholeModel } from "../lib/load-whole-model.js";
import { writeArtifact } from "../lib/write-artifact.js";

export async function exportCommand(args: string[], cwd: string): Promise<number> {
  let flags;
  try {
    flags = parseExportArgs(args);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }

  // `export` has never used exit 2 for a metadata problem — only for a bad CLI
  // flag (see parseExportArgs above). An unresolvable collection, a broken config and a
  // model with errors are the same class of problem and all exit 1.
  //
  // Core + descriptive (forge) types so decision/principle records load.
  const model = await loadWholeModel(cwd, { base: [...defaultLoadMemoryProviders, forgeTypesProvider] });
  if (model === undefined) return 1;

  // `--effective` materializes the super chain (every inherited member and attribute
  // on the node that inherits it), so a reader that is not a loader — the explorer
  // builder, a port without this project's providers — never resolves `extends` itself.
  const json = flags.effective ? canonicalSerializeEffective(model.root) : canonicalSerialize(model.root);

  await writeArtifact("export", json, cwd, flags.out);
  return 0;
}
