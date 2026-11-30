// A package declared once on the file root ("metadata.root": { "package": ... }) is the file's DEFAULT,
// not a property of each node: `obj.package` is the package the node itself declares (undefined here, and
// the canonical serializer relies on that to not re-emit an inherited package), while the resolution key
// and `effectivePackage()` carry the effective one. A generator `filter` that selects by package uses
// the effective one.
import { test, expect } from "bun:test";
import { MetaDataLoader, isMetaObject, effectivePackageOf } from "@metaobjectsdev/metadata";
import { effectivePackage } from "../src/index.js";

const model = JSON.stringify({
  "metadata.root": { package: "acme::tasks", children: [
    { "object.entity": { name: "Task", children: [{ "field.long": { name: "id" } }] } },
    { "object.entity": { package: "acme::other", name: "Tag", children: [{ "field.long": { name: "id" } }] } },
  ] },
});

test("a file-root package is visible through effectivePackage, not through the declared `package`", async () => {
  const r = await MetaDataLoader.fromString(model, "json");
  const objs = r.root.children().filter(isMetaObject);
  const task = objs.find((o) => o.name === "Task")!;
  const tag = objs.find((o) => o.name === "Tag")!;
  expect(task.resolutionKey()).toBe("acme::tasks::Task");
  expect(task.package).toBeUndefined();
  expect(effectivePackage(task)).toBe("acme::tasks");
  expect(effectivePackageOf(task)).toBe("acme::tasks");
  expect(tag.package).toBe("acme::other");
  expect(effectivePackage(tag)).toBe("acme::other");
  expect(objs.filter((o) => effectivePackage(o) === "acme::tasks").map((o) => o.name)).toEqual(["Task"]);
});
