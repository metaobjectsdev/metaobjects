// Template for `screens.places.ts` — typed place names, addresses, `words` keys,
// `canOpen`, per-frame menus, `landingPlace`, and `createAppOpen` / `createAppWords`.
//
// Emits pure TypeScript (value imports from `@metaobjectsdev/runtime-web` only; React
// types are `import type` and erased at runtime). All place names and arrows come from
// `screensPlacesModelOf(root)`, which reuses `screenMap(root)` directly.

import {
  GENERATED_EDIT_NOTE,
  GENERATED_HEADER,
  TsWriter,
  arr,
  key,
  str,
  type ScreensMenuNode,
  type ScreensPlaceInfo,
  type ScreensPlacesModel,
} from "@metaobjectsdev/codegen-ts/engine";

function unionLiteral(values: readonly string[]): string {
  return values.length === 0 ? "never" : values.map(str).join(" | ");
}

function writeMenuNodes(w: TsWriter, nodes: readonly ScreensMenuNode[]): void {
  for (const node of nodes) {
    if (node.children.length === 0) {
      w.line(
        `{ place: ${str(node.place)}, wordKey: ${str(node.wordKey)}, hasSteps: ${String(node.hasSteps)}, children: [] },`,
      );
    } else {
      w.block("{", () => {
        w.line(`place: ${str(node.place)},`);
        w.line(`wordKey: ${str(node.wordKey)},`);
        w.line(`hasSteps: ${String(node.hasSteps)},`);
        w.block("children: [", () => {
          writeMenuNodes(w, node.children);
        }, "],");
      }, "},");
    }
  }
}

/** Render `screens.places.ts` for `model`. */
export function renderScreensPlacesFile(model: ScreensPlacesModel): string {
  const w = new TsWriter();
  writeScreensPlacesFile(w, model);
  return w.toString();
}

/** Write `screens.places.ts` (header, imports, types, constants, helpers) into `w`. */
export function writeScreensPlacesFile(w: TsWriter, model: ScreensPlacesModel): void {
  const allPlaces = model.places;
  const routePlaces = allPlaces.filter((p) => p.addressable);
  const stepPlaces = allPlaces.filter((p) => p.kind === "step");
  const frameNames = model.frames.map((f) => f.framePlace);

  w.header(
    `// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`,
    "// Source metadata: screens places, menus, permissions and word keys.",
  );

  const webOpen = w.use("webOpen", "@metaobjectsdev/runtime-web");
  const createWords = w.use("createWords", "@metaobjectsdev/runtime-web");
  const openFnType = w.useType("OpenFn", "@metaobjectsdev/runtime-web");
  const screenPagesType = w.useType("ScreenPages", "@metaobjectsdev/runtime-web");
  const uiMenuItemType = w.useType("UiMenuItem", "@metaobjectsdev/runtime-web");
  const webOpenType = w.useType("WebOpen", "@metaobjectsdev/runtime-web");
  const webOpenOptionsType = w.useType("WebOpenOptions", "@metaobjectsdev/runtime-web");
  const wordsLookupType = w.useType("WordsLookup", "@metaobjectsdev/runtime-web");
  const wordsTableType = w.useType("WordsTable", "@metaobjectsdev/runtime-web");
  const componentType = w.useType("ComponentType", "react");
  const uiComponentMapType = w.useType("UiComponentMap", "@metaobjectsdev/react");

  w.blank();
  w.doc("Every place on the model's screen map (derived places, written pages, and steps).");
  w.line(`export type Place = ${unionLiteral(allPlaces.map((p) => p.name))};`);

  w.blank();
  w.doc("Every place that has an address and may be bound in `screens.pages`. Steps have no address.");
  w.line(`export type RoutePlace = ${unionLiteral(routePlaces.map((p) => p.name))};`);

  w.blank();
  w.doc("Nested step places. Steps live inside their parent page and carry no address or component.");
  w.line(`export type StepPlace = ${unionLiteral(stepPlaces.map((p) => p.name))};`);

  w.blank();
  w.doc("Application shell frames named by `app.client @shell`.");
  w.line(`export type FrameName = ${unionLiteral(frameNames)};`);

  w.blank();
  w.doc("Declared and derived outgoing moves per place, used to type `useOpen(from)`.");
  w.block("export interface PlaceOpens {", () => {
    for (const p of allPlaces) {
      w.line(`readonly ${key(p.name)}: ${unionLiteral(p.opens)};`);
    }
  });

  w.blank();
  w.doc("Every permission point the model defines (derived CRUD, transitions, and operations).");
  w.line(
    `export type AppPermission = ${model.permissions.length === 0 ? "string" : unionLiteral(model.permissions)};`,
  );

  w.blank();
  w.doc("Word keys for place titles (`<place>.title` and `<Object>.<group>.title`).");
  w.line(`export type PlaceTitleWordKey = ${unionLiteral(allPlaces.map((p) => p.wordKey))};`);

  w.blank();
  w.doc("Every generated word key for places, groups, fields, enums, and actions.");
  w.line(
    `export type ScreenWordKey = ${model.wordKeys.length === 0 ? "PlaceTitleWordKey" : unionLiteral(model.wordKeys)};`,
  );

  w.blank();
  w.doc("Model type parameter for `defineScreens<ScreensModel>({ ... })`.");
  w.block("export interface ScreensModel {", () => {
    w.line("readonly places: RoutePlace;");
    w.line("readonly permissions: AppPermission;");
    w.line("readonly words: ScreenWordKey;");
    w.line(`readonly component: ${componentType}<any>;`);
    w.line(`readonly parts: ${uiComponentMapType};`);
  });

  w.blank();
  w.block("export interface GeneratedPlaceMeta {", () => {
    w.line("readonly name: Place;");
    w.line('readonly kind: "page" | "step" | "list" | "view" | "create" | "update";');
    w.line("readonly title: string;");
    w.line("readonly parent: Place | null;");
    w.line("readonly object: string | null;");
    w.line("readonly group: string | null;");
    w.line("readonly addressable: boolean;");
    w.line("readonly defaultPath: string | null;");
    w.line("readonly permission: AppPermission | null;");
    w.line("readonly wordKey: PlaceTitleWordKey;");
  });

  w.blank();
  w.doc("Every place from the loaded screen map.");
  w.block("export const PLACES: Readonly<Record<Place, GeneratedPlaceMeta>> = {", () => {
    for (const p of allPlaces) {
      w.line(
        `${key(p.name)}: { name: ${str(p.name)}, kind: ${str(p.kind)}, title: ${str(p.defaultTitle)}, parent: ${p.parent === null ? "null" : str(p.parent)}, object: ${p.object === null ? "null" : str(p.object)}, group: ${p.group === null ? "null" : str(p.group)}, addressable: ${String(p.addressable)}, defaultPath: ${p.defaultPath === null ? "null" : str(p.defaultPath)}, permission: ${p.permission === null ? "null" : str(p.permission)}, wordKey: ${str(p.wordKey)} },`,
      );
    }
  }, "} as const;");

  w.blank();
  w.line("export const ROUTE_PLACES: readonly RoutePlace[] = ", arr(routePlaces.map((p) => str(p.name))), " as const;");

  w.blank();
  w.doc("Derived default addresses, matching the generated REST routes.");
  w.block("export const PLACE_PATHS: Readonly<Record<RoutePlace, string>> = {", () => {
    for (const p of routePlaces) {
      w.line(`${key(p.name)}: ${str(p.defaultPath!)},`);
    }
  }, "} as const;");

  w.blank();
  w.doc("Single-segment object collection names, matching `@collectionName` and REST routes.");
  w.block("export const PLACE_COLLECTIONS: Readonly<Record<string, string>> = {", () => {
    for (const obj of model.objects) {
      if (obj.singleCollectionSegment !== undefined) {
        w.line(`${key(obj.qualifier)}: ${str(obj.singleCollectionSegment)},`);
      }
    }
  }, "} as const;");

  const explicitDefaultPaths = routePlaces.filter((p) => p.needsExplicitWebOpenPath && p.defaultPath !== null);
  w.blank();
  w.block("const EXPLICIT_DEFAULT_PATHS: Readonly<Partial<Record<RoutePlace, string>>> = {", () => {
    for (const p of explicitDefaultPaths) {
      w.line(`${key(p.name)}: ${str(p.defaultPath!)},`);
    }
  }, "};");

  w.blank();
  w.doc("Permission required for each derived place, from the model's access rules.");
  w.block("export const PLACE_PERMISSIONS: Readonly<Partial<Record<RoutePlace, AppPermission>>> = {", () => {
    for (const p of routePlaces) {
      if (p.permission !== null) {
        w.line(`${key(p.name)}: ${str(p.permission)},`);
      }
    }
  }, "} as const;");

  w.blank();
  w.doc("Delete permission per writable object.");
  w.block("export const PLACE_DELETE_PERMISSIONS: Readonly<Record<string, AppPermission>> = {", () => {
    for (const obj of model.objects) {
      if (obj.deletePermission !== null) {
        w.line(`${key(obj.qualifier)}: ${str(obj.deletePermission)},`);
      }
    }
  }, "} as const;");

  const alwaysDenied = allPlaces.filter((p) => p.alwaysDenied);
  w.blank();
  w.line(
    "const ALWAYS_DENIED_PLACES: ReadonlySet<Place> = new Set(",
    arr(alwaysDenied.map((p) => str(p.name))),
    ");",
  );

  const writtenReachable: readonly ScreensPlaceInfo[] = allPlaces.filter(
    (p) => p.object === null && !p.isFrame && p.reachableDerivedPlaces.length > 0,
  );
  w.blank();
  w.block("const WRITTEN_REACHABLE_DERIVED: Readonly<Partial<Record<Place, readonly RoutePlace[]>>> = {", () => {
    for (const p of writtenReachable) {
      w.line(`${key(p.name)}: `, arr(p.reachableDerivedPlaces.map(str)), ",");
    }
  }, "};");

  w.blank();
  w.doc("True when the model declares `api.guard: required`.");
  w.line(`export const API_GUARDED = ${String(model.guarded)};`);

  w.blank();
  w.doc("Default place title words: written places use `@title`, derived places use the object name (plural for list).");
  w.block("export const PLACE_WORDS: Readonly<Record<PlaceTitleWordKey, string>> = {", () => {
    for (const p of allPlaces) {
      w.line(`${key(p.wordKey)}: ${str(p.defaultTitle)},`);
    }
  }, "} as const;");

  w.blank();
  w.block("export interface GeneratedMenuNode {", () => {
    w.line("readonly place: RoutePlace;");
    w.line("readonly wordKey: PlaceTitleWordKey;");
    w.line("readonly hasSteps: boolean;");
    w.line("readonly children: readonly GeneratedMenuNode[];");
  });

  w.blank();
  w.doc("Ordered menus per `app.client @shell` frame. Two fronts produce two menus.");
  w.block("export const MENUS: Readonly<Record<FrameName, readonly GeneratedMenuNode[]>> = {", () => {
    for (const frame of model.frames) {
      w.block(`${key(frame.framePlace)}: [`, () => {
        writeMenuNodes(w, frame.items);
      }, "],");
    }
  }, "} as const;");

  w.blank();
  w.doc("Map from `app.client` name to its `@shell` frame place.");
  w.block("export const CLIENT_FRAMES: Readonly<Record<string, FrameName>> = {", () => {
    for (const [client, frame] of Object.entries(model.clientFrames)) {
      w.line(`${key(client)}: ${str(frame)},`);
    }
  }, "} as const;");

  w.blank();
  w.line(
    `export const DEFAULT_FRAME: FrameName | undefined = ${frameNames[0] !== undefined ? str(frameNames[0]) : "undefined"};`,
  );

  // `canOpen` and `canDeleteObject`
  w.blank();
  w.doc(
    "Whether a person with `can` may open `place`, derived from the model's access rules.",
    "Client-side convenience only: the server stays the real guard.",
  );
  w.block(
    "export function canOpen(place: Place, can?: ((permission: AppPermission) => boolean) | undefined): boolean {",
    () => {
      w.line("if (ALWAYS_DENIED_PLACES.has(place)) return false;");
      w.line("const perm = PLACE_PERMISSIONS[place as RoutePlace];");
      w.block("if (perm !== undefined) {", () => {
        w.line("return can !== undefined ? can(perm) : !API_GUARDED;");
      });
      w.line("const derived = WRITTEN_REACHABLE_DERIVED[place];");
      w.block("if (derived !== undefined && derived.length > 0) {", () => {
        w.line("return derived.some((target) => canOpen(target, can));");
      });
      w.line("return true;");
    },
  );

  w.blank();
  w.doc("Whether a person with `can` may delete records of `object`.");
  w.block(
    "export function canDeleteObject(object: string, can?: ((permission: AppPermission) => boolean) | undefined): boolean {",
    () => {
      w.line("const perm = PLACE_DELETE_PERMISSIONS[object];");
      w.line("if (perm === undefined) return false;");
      w.line("return can !== undefined ? can(perm) : !API_GUARDED;");
    },
  );

  w.blank();
  w.block(
    `export function hasBoundComponent(pages: ${screenPagesType}<RoutePlace, any> | undefined, place: RoutePlace): boolean {`,
    () => {
      w.line("const entry = pages?.[place];");
      w.line('return typeof entry === "function" || (typeof entry === "object" && entry !== null && typeof entry.component === "function");');
    },
  );

  w.blank();
  w.block(
    `export function extractPagePaths(pages: ${screenPagesType}<RoutePlace, any> | undefined): Partial<Record<RoutePlace, string>> {`,
    () => {
      w.line("const out: Partial<Record<RoutePlace, string>> = { ...EXPLICIT_DEFAULT_PATHS };");
      w.line("if (pages === undefined) return out;");
      w.block("for (const [place, entry] of Object.entries(pages)) {", () => {
        w.block('if (typeof entry === "object" && entry !== null && typeof entry.path === "string") {', () => {
          w.line("out[place as RoutePlace] = entry.path;");
        });
      });
      w.line("return out;");
    },
  );

  w.blank();
  w.doc("Create the model-aware `webOpen` instance, honoring `pages` path overrides and route collection segments.");
  w.block(
    `export function createAppOpen(options?: Omit<${webOpenOptionsType}<RoutePlace>, "places" | "collections"> & { readonly pages?: ${screenPagesType}<RoutePlace, any> | undefined }): ${webOpenType}<RoutePlace> {`,
    () => {
      w.line("const paths: Partial<Record<RoutePlace, string>> = { ...extractPagePaths(options?.pages), ...options?.paths };");
      w.block(`return ${webOpen}<RoutePlace>({`, () => {
        w.line("...options,");
        w.line("places: ROUTE_PLACES,");
        w.line("collections: PLACE_COLLECTIONS,");
        w.line("paths,");
      }, "});");
    },
  );

  w.blank();
  w.doc("Create the model-aware `words` lookup seeded with generated place titles.");
  w.block(
    `export function createAppWords(options?: { readonly words?: ${wordsTableType}<ScreenWordKey> | undefined; readonly locales?: Readonly<Record<string, ${wordsTableType}<ScreenWordKey>>> | undefined; readonly locale?: string | undefined }): ${wordsLookupType}<ScreenWordKey> {`,
    () => {
      w.block(`return ${createWords}<ScreenWordKey>({`, () => {
        w.line("words: options?.words,");
        w.line("fallback: PLACE_WORDS,");
        w.line("locales: options?.locales,");
        w.line("locale: options?.locale,");
      }, "});");
    },
  );

  w.blank();
  w.block("export interface BuildMenuOptions {", () => {
    w.line("readonly frame?: FrameName | undefined;");
    w.line("readonly can?: ((permission: AppPermission) => boolean) | undefined;");
    w.line(`readonly open?: ${openFnType}<RoutePlace> | undefined;`);
    w.line(`readonly pages?: ${screenPagesType}<RoutePlace, any> | undefined;`);
    w.line("readonly currentPlace?: RoutePlace | undefined;");
    w.line(`readonly words?: ${wordsLookupType}<ScreenWordKey> | undefined;`);
  });

  w.blank();
  w.block("function isMenuItemActive(itemPlace: RoutePlace, currentPlace: RoutePlace | undefined): boolean {", () => {
    w.line("if (currentPlace === undefined) return false;");
    w.line("if (itemPlace === currentPlace) return true;");
    w.line("const itemMeta = PLACES[itemPlace];");
    w.line("const currentMeta = PLACES[currentPlace];");
    w.line('return itemMeta.kind === "list" && itemMeta.object !== null && itemMeta.object === currentMeta.object;');
  });

  w.blank();
  w.doc(
    "Build the filtered menu for `frame` (defaults to `DEFAULT_FRAME`) in declared `@opens` order.",
    "A place that only opens others (no bound component) is a section; disallowed items and empty sections are omitted.",
  );
  w.block(`export function buildMenu(options: BuildMenuOptions = {}): ${uiMenuItemType}<RoutePlace>[] {`, () => {
    w.line("const frame = options.frame ?? DEFAULT_FRAME;");
    w.line("if (frame === undefined) return [];");
    w.line("const nodes = MENUS[frame];");
    w.line("if (nodes === undefined) return [];");
    w.line("const words = options.words ?? createAppWords();");
    w.block(`const convert = (items: readonly GeneratedMenuNode[]): ${uiMenuItemType}<RoutePlace>[] => {`, () => {
      w.line(`const out: ${uiMenuItemType}<RoutePlace>[] = [];`);
      w.block("for (const node of items) {", () => {
        w.line("const isSection = node.children.length > 0 && !node.hasSteps && !hasBoundComponent(options.pages, node.place);");
        w.block("if (isSection) {", () => {
          w.line("const children = convert(node.children);");
          w.line("if (children.length === 0) continue;");
          w.line("out.push({ place: node.place, label: words(node.wordKey), children });");
          w.line("continue;");
        });
        w.line("if (!canOpen(node.place, options.can)) continue;");
        w.block("out.push({", () => {
          w.line("place: node.place,");
          w.line("label: words(node.wordKey),");
          w.line("...(options.open !== undefined ? { href: options.open.href(node.place) } : {}),");
          w.line("active: isMenuItemActive(node.place, options.currentPlace),");
        }, "});");
      });
      w.line("return out;");
    }, "};");
    w.line("return convert(nodes);");
  });

  w.blank();
  w.doc("The landing page: the first entry in the frame's menu that the person may open.");
  w.block(
    "export function landingPlace(options: Pick<BuildMenuOptions, \"frame\" | \"can\" | \"pages\"> = {}): RoutePlace | undefined {",
    () => {
      w.line("const items = buildMenu(options);");
      w.block(`const firstLeaf = (list: readonly ${uiMenuItemType}<RoutePlace>[]): RoutePlace | undefined => {`, () => {
        w.block("for (const item of list) {", () => {
          w.block("if (item.children !== undefined && item.children.length > 0 && item.href === undefined) {", () => {
            w.line("const nested = firstLeaf(item.children);");
            w.line("if (nested !== undefined) return nested;");
          });
          w.block("else {", () => {
            w.line("return item.place;");
          });
        });
        w.line("return undefined;");
      }, "};");
      w.line("return firstLeaf(items);");
    },
  );
}
