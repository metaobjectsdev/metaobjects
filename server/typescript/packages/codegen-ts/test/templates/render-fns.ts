// The queries `write*` functions rendered to a file's text, for tests that assert on one
// function's output: each is written through its own `TsWriter`, so the text carries its imports.

import type { MetaObject } from "@metaobjectsdev/metadata";
import type { RenderContext } from "../../src/render-context.js";
import {
  writeCreateFn,
  writeDeleteByIdFn,
  writeFindByIdFn,
  writeInsertPreservingFn,
  writeListFn,
  writeReverseFinderFns,
  writeUpdateFn,
} from "../../src/templates/queries.js";
import { TsWriter } from "../../src/writer/ts-writer.js";

const render = (write: (w: TsWriter) => void): string => {
  const w = new TsWriter();
  write(w);
  return w.toString();
};

export const renderFindByIdFn = (entity: MetaObject, ctx: RenderContext, readVar?: string): string =>
  render((w) => writeFindByIdFn(w, entity, ctx, readVar));
export const renderListFn = (entity: MetaObject, ctx: RenderContext, readVar?: string): string =>
  render((w) => writeListFn(w, entity, ctx, readVar));
export const renderCreateFn = (entity: MetaObject, ctx: RenderContext): string => render((w) => writeCreateFn(w, entity, ctx));
export const renderInsertPreservingFn = (entity: MetaObject, ctx: RenderContext): string =>
  render((w) => writeInsertPreservingFn(w, entity, ctx));
export const renderUpdateFn = (entity: MetaObject, ctx: RenderContext): string => render((w) => writeUpdateFn(w, entity, ctx));
export const renderDeleteByIdFn = (entity: MetaObject, ctx: RenderContext): string =>
  render((w) => writeDeleteByIdFn(w, entity, ctx));
export const renderReverseFinderFns = (entity: MetaObject, fk: Parameters<typeof writeReverseFinderFns>[2], ctx: RenderContext, readVar?: string): string =>
  render((w) => writeReverseFinderFns(w, entity, fk, ctx, readVar));
