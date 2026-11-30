// An owned entity generator moving onto the writer subclasses EntityFileWriter, so the engine
// entry exports it by name: before 1.3.0 it was reachable only through the templates/* subpaths.
import { expect, test } from "bun:test";
import { EntityFileWriter as FromEngine, TsWriter } from "../src/engine.js";
import { EntityFileWriter } from "../src/templates/entity-file.js";

test("the engine entry exports EntityFileWriter, the same class the entity template uses", () => {
  expect(FromEngine).toBe(EntityFileWriter);
  expect(FromEngine.prototype).toBeInstanceOf(TsWriter);
});
