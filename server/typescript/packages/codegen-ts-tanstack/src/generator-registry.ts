// ADR-0021 D3 — this package's SLICE of the stable-name generator registry.
// See the react package's copy for why the catalog is composed rather than central.

import type { GeneratorRegistryEntry } from "@metaobjectsdev/codegen-ts";
import { tanstackQuery } from "./tanstack-query.js";
import { tanstackGrid } from "./tanstack-grid.js";
import { tanstackGridHook, gridHookRequiredForRun } from "./tanstack-grid-hook.js";
import { screensRoutes, screensRoutesRequiredForRun } from "./screens-routes.js";
import { screensPages } from "./screens-pages.js";
import { REFERENCE_GENERATOR_NAMES } from "./reference-templates.js";

/** True iff this package ships a copyable reference template for `name`. */
function ejectable(name: string): boolean {
  return (REFERENCE_GENERATOR_NAMES as readonly string[]).includes(name);
}

export const tanstackGeneratorRegistry: Record<string, GeneratorRegistryEntry> = {
  hooks: {
    name: "hooks",
    kind: "generator",
    layer: "client",
    description:
      "Per-entity TanStack Query hooks (useEntity / useEntities / useCreate / useUpdate / useDelete).",
    tier: "native",
    factory: () => tanstackQuery(),
    factoryExport: "tanstackQuery",
    options: "filter?, target?",
    framework: "tanstack",
    requires: ["entity"],
    runtimePackages: ["@metaobjectsdev/runtime-web", "@metaobjectsdev/tanstack"],
    runtimePeers: ["@tanstack/react-query"],
    configKeys: ["extStyle", "clientDirective"],
    ejectable: ejectable("hooks"),
  },
  grid: {
    name: "grid",
    kind: "generator",
    layer: "client",
    description:
      "Per-entity TanStack Table column definitions, from a layout.dataGrid declaration.",
    tier: "native",
    factory: () => tanstackGrid(),
    factoryExport: "tanstackGrid",
    options: "filter?, tphSubtypeGrids?, target?, componentMap?, screens?",
    framework: "tanstack",
    requires: ["entity"],
    runtimePackages: ["@metaobjectsdev/runtime-web"],
    runtimePeers: ["@tanstack/react-table", "react"],
    configKeys: ["extStyle", "clientDirective"],
    ejectable: ejectable("grid"),
  },
  "grid-hook": {
    name: "grid-hook",
    kind: "generator",
    layer: "client",
    description:
      "Per-entity server-driven grid state hook (sort/filter/page) over the generated columns.",
    tier: "native",
    factory: () => tanstackGridHook(),
    factoryExport: "tanstackGridHook",
    options: "filter?, tphSubtypeGrids?, target?",
    framework: "tanstack",
    // `grid` is here because the emitted hook imports the columns module's filter
    // PRESET constants — an edge that only exists when a layout.dataGrid declares a
    // `filter`. Derived, not assumed: the probe fixture declares one precisely so this
    // edge is visible to the gate rather than left to prose.
    requires: ["entity", "grid", "hooks"],
    requiresForRun: ({ generator, root }) => gridHookRequiredForRun(generator, root),
    runtimePackages: ["@metaobjectsdev/runtime-web", "@metaobjectsdev/tanstack"],
    runtimePeers: ["@tanstack/react-query", "@tanstack/react-table", "react"],
    configKeys: ["extStyle", "clientDirective"],
    ejectable: ejectable("grid-hook"),
  },
  "screens-routes": {
    name: "screens-routes",
    kind: "generator",
    layer: "client",
    description:
      "Application places, addresses, words keys, canOpen, per-frame menus, typed useOpen, and React routes from the model's screen map.",
    tier: "native",
    factory: () => screensRoutes(),
    factoryExport: "screensRoutes",
    options: "target?, componentMap?, derivedScreens?",
    framework: "tanstack",
    requires: ["entity", "form", "grid", "grid-hook", "hooks"],
    requiresForRun: ({ generator, generators, root }) =>
      screensRoutesRequiredForRun(generator, generators, root),
    runtimePackages: ["@metaobjectsdev/react", "@metaobjectsdev/runtime-web", "@metaobjectsdev/tanstack"],
    runtimePeers: ["@tanstack/react-query", "@tanstack/react-table", "react", "react-hook-form"],
    configKeys: ["extStyle", "clientDirective", "outputLayout"],
    ejectable: ejectable("screens-routes"),
  },
  "screens-pages": {
    name: "screens-pages",
    kind: "generator",
    layer: "client",
    description:
      "Whole pages from the generated list, record and form: a list page with a side drawer, a record page with related-list tabs, pages to add and edit, and a table of their routes.",
    tier: "native",
    factory: () => screensPages(),
    factoryExport: "screensPages",
    options: "filter?, target?, componentMap?, screens?",
    framework: "tanstack",
    requires: ["entity", "grid"],
    runtimePackages: ["@metaobjectsdev/react", "@metaobjectsdev/runtime-web", "@metaobjectsdev/tanstack"],
    runtimePeers: ["@tanstack/react-query", "@tanstack/react-table", "react"],
    configKeys: ["extStyle", "clientDirective", "outputLayout"],
    ejectable: ejectable("screens-pages"),
  },
};
