// The fetcher of a generated hook. The page works with model names; the fetcher converts to and
// from the JSON names at the border, and is the plain one when the type has no renamed field.

import { importType, localJsonNames, type TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject } from "@metaobjectsdev/metadata";

const RUNTIME_WEB = "@metaobjectsdev/runtime-web";

/** The type of a names table in a file that runs in the browser. */
export const JSON_NAMES_TYPE = importType("JsonNames", RUNTIME_WEB);

/** The expression for the fetcher of a hook that reads or writes `obj`. */
export function pathFetcher(w: TsWriter, obj: MetaObject): string {
  const fetcher = `${w.use("useEntityPathFetcher", "@metaobjectsdev/tanstack")}()`;
  const names = localJsonNames(w, obj, JSON_NAMES_TYPE);
  return names === undefined ? fetcher : `${w.use("jsonFetcher", RUNTIME_WEB)}(${fetcher}, ${names})`;
}

/** The last argument of `buildFilterQs` over `obj`: `, <table>`, or nothing. */
export function filterNamesArg(w: TsWriter, obj: MetaObject): string {
  const names = localJsonNames(w, obj, JSON_NAMES_TYPE);
  return names === undefined ? "" : `, ${names}`;
}
