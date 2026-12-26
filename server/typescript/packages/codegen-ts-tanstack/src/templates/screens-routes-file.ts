// Template for `screens.routes.tsx` — model-typed `useOpen`, `<ScreensApp>` shell,
// permission-checked routes, and default list / record / create / update screens with
// the free arrows of design §6.3.
//
// No third-party router dependency: routes run over `webOpen`'s `AddressAdapter`
// (`browserAddress` / `memoryAddress`) behind the `open` of `defineScreens`.

import {
  GENERATED_EDIT_NOTE,
  GENERATED_HEADER,
  TsWriter,
  barrelEntrySpecifier,
  barrelModuleSpecifier,
  relativeModuleSpecifier,
  str,
  withExt,
  type RenderContext,
  type ScreensObjectInfo,
  type ScreensPlacesModel,
} from "@metaobjectsdev/codegen-ts/engine";

/** Options of the screens routes template. */
export interface ScreensRoutesRenderOpts {
  /**
   * The app's component map module (UI catalog, exporting `components`). Absent: the
   * default map (`@metaobjectsdev/react`'s `defaultComponents` + `@metaobjectsdev/tanstack`'s
   * `defaultDataGrid`), overlaid with `screens.parts` when supplied.
   */
  componentMap?: string | undefined;
  /**
   * How derived places (`Object.list`, `.view`, `.create`, `.update`) are drawn when not
   * bound in `screens.pages`:
   *   - `"generated"` (default): wires the generated `.hooks`, `.columns`, `.grid`, `.form` files.
   *   - `"custom"`: delegates derived places to `<ScreensApp renderDerived={...} />`, importing
   *     no per-entity UI files (for runtime-driven apps like `examples/dynamic-grid`).
   */
  derivedScreens?: "generated" | "custom" | undefined;
  /**
   * Whether the run writes a generated `<Entity>Record` for an object (its `recordFile()` is
   * wired to the same target). In a model with groups the record screen then shows that part,
   * with its sections and related lists. Absent: no object has one.
   */
  hasRecordPart?: ((object: ScreensObjectInfo) => boolean) | undefined;
}

function capitalize(s: string): string {
  return s.length > 0 ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function safeIdent(name: string): string {
  return name.replace(/[^A-Za-z0-9_$]/g, "_");
}

/** Render `screens.routes.tsx` for `model`. */
export function renderScreensRoutesFile(
  model: ScreensPlacesModel,
  ctx: RenderContext,
  opts: ScreensRoutesRenderOpts = {},
): string {
  const w = new TsWriter();
  writeScreensRoutesFile(w, model, ctx, opts);
  return w.toString();
}

/** Write `screens.routes.tsx` into `w`. */
export function writeScreensRoutesFile(
  w: TsWriter,
  model: ScreensPlacesModel,
  ctx: RenderContext,
  opts: ScreensRoutesRenderOpts = {},
): void {
  const mode = opts.derivedScreens ?? "generated";
  const placesSpec = withExt("./screens.places", ctx.extStyle);

  w.header(
    `// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`,
    "// Source metadata: model-driven menu, routes, typed useOpen, and default screens.",
  );

  const useEffect = w.use("useEffect", "react");
  const useMemo = w.use("useMemo", "react");
  const useState = w.use("useState", "react");
  const reactElement = w.useType("ReactElement", "react");
  const reactNode = w.useType("ReactNode", "react");

  const parts = (obj: ScreensObjectInfo): GeneratedParts => ({
    list: obj.hasListPart,
    record: model.hasGroups && obj.hasItemRoute && opts.hasRecordPart?.(obj) === true,
    form: model.hasWholeForms,
  });
  const drawsRowsHere = mode === "generated" && model.objects.some((obj) => {
    const { list, record } = parts(obj);
    return (!list && (!obj.hasDataGrid || obj.isTphSubtype)) || (!record && obj.hasItemRoute);
  });
  const recordKeyType = w.useType("RecordKey", "@metaobjectsdev/runtime-web");
  const resolvedPlaceType = w.useType("ResolvedPlace", "@metaobjectsdev/runtime-web");
  const screensConfigType = w.useType("ScreensConfig", "@metaobjectsdev/runtime-web");
  const uiBreadcrumbItemType = w.useType("UiBreadcrumbItem", "@metaobjectsdev/runtime-web");
  const uiMenuItemType = w.useType("UiMenuItem", "@metaobjectsdev/runtime-web");
  const webOpenType = w.useType("WebOpen", "@metaobjectsdev/runtime-web");
  const wordsLookupType = w.useType("WordsLookup", "@metaobjectsdev/runtime-web");

  const screensProvider = w.use("ScreensProvider", "@metaobjectsdev/react");
  const createUseOpen = w.use("createUseOpen", "@metaobjectsdev/react");
  const fullUiMapType = w.useType("FullUiComponentMap", "@metaobjectsdev/react");

  const defaultComponents = opts.componentMap === undefined ? w.use("defaultComponents", "@metaobjectsdev/react") : undefined;
  const defaultDataGrid = opts.componentMap === undefined ? w.use("defaultDataGrid", "@metaobjectsdev/tanstack") : undefined;
  const customComponents =
    opts.componentMap !== undefined
      ? w.use("components", relativeModuleSpecifier(ctx.outputLayout, undefined, opts.componentMap, ctx.extStyle), "baseUi")
      : undefined;

  // Import places module symbols.
  const placesConst = w.use("PLACES", placesSpec);
  const routePlacesConst = w.use("ROUTE_PLACES", placesSpec);
  const buildMenu = w.use("buildMenu", placesSpec);
  const canDeleteObject = w.use("canDeleteObject", placesSpec);
  const canOpen = w.use("canOpen", placesSpec);
  const createAppOpen = w.use("createAppOpen", placesSpec);
  const createAppWords = w.use("createAppWords", placesSpec);
  const landingPlace = w.use("landingPlace", placesSpec);

  const placeType = w.useType("Place", placesSpec);
  const routePlaceType = w.useType("RoutePlace", placesSpec);
  const frameNameType = w.useType("FrameName", placesSpec);
  const placeOpensType = w.useType("PlaceOpens", placesSpec);
  const screenWordKeyType = w.useType("ScreenWordKey", placesSpec);
  const screensModelType = w.useType("ScreensModel", placesSpec);

  w.blank();
  w.line(`export * from ${str(placesSpec)};`);

  w.blank();
  w.doc(
    "Model-typed `useOpen(from)` hook. Inside a hand page, accepts ONLY the places",
    "that place is declared to open in the model.",
  );
  w.line(`export const useOpen = ${createUseOpen}<${placeType}, ${placeOpensType}>();`);

  w.blank();
  w.doc("Props passed to a component bound to a place in `screens.pages`.");
  w.block("export interface ScreenRouteProps {", () => {
    w.line(`readonly place: ${routePlaceType};`);
    w.line(`readonly recordKey?: ${recordKeyType} | undefined;`);
    w.line("readonly values?: Readonly<Record<string, unknown>> | undefined;");
    w.line("readonly filter?: Readonly<Record<string, unknown>> | undefined;");
  });

  w.blank();
  w.doc("Context passed to `renderDerived` when custom derived-screen rendering is supplied.");
  w.block("export interface DerivedScreenContext {", () => {
    w.line(`readonly open: ${webOpenType}<${routePlaceType}>;`);
    w.line(`readonly words: ${wordsLookupType}<${screenWordKeyType}>;`);
    w.line(`readonly canOpen: (place: ${routePlaceType}) => boolean;`);
    w.line("readonly canDelete: (object: string) => boolean;");
    w.line(`readonly ui: ${fullUiMapType};`);
  });

  w.blank();
  w.block("export interface ScreensAppProps {", () => {
    w.line(`readonly screens: ${screensConfigType}<${screensModelType}>;`);
    w.line(`readonly frame?: ${frameNameType} | undefined;`);
    w.line("readonly title?: string | undefined;");
    w.line(`readonly headerActions?: ${reactNode};`);
    w.line(
      `readonly renderDerived?: ((resolved: ${resolvedPlaceType}<${routePlaceType}>, ctx: DerivedScreenContext) => ${reactNode}) | undefined;`,
    );
    w.line(`readonly extraMenuItems?: readonly ${uiMenuItemType}<string>[] | undefined;`);
  });

  // Value formatter + helper functions
  if (drawsRowsHere) {
    w.blank();
    w.block("function formatFieldValue(value: unknown): string {", () => {
      w.line('if (value === null || value === undefined || value === "") return "—";');
      w.line('if (typeof value === "boolean") return value ? "Yes" : "No";');
      w.line('if (typeof value === "object") return JSON.stringify(value);');
      w.line("return String(value);");
    });
  }

  w.blank();
  w.block(`function resolveAppOpen(screens: ${screensConfigType}<${screensModelType}>): ${webOpenType}<${routePlaceType}> {`, () => {
    w.line(`const raw = screens.open as ${webOpenType}<${routePlaceType}> | undefined;`);
    w.line(
      'const isWeb = raw !== undefined && typeof raw.parse === "function" && typeof raw.presentation === "function" && "address" in raw;',
    );
    w.line("if (!isWeb) return " + createAppOpen + "({ pages: screens.pages });");
    w.line(`const sampleView = ${routePlacesConst}.find((p) => ${placesConst}[p].kind === "view");`);
    w.line(`const sampleCreate = ${routePlacesConst}.find((p) => ${placesConst}[p].kind === "create");`);
    w.line(`const sampleUpdate = ${routePlacesConst}.find((p) => ${placesConst}[p].kind === "update");`);
    w.block(`return ${createAppOpen}({`, () => {
      w.line("address: raw.address,");
      w.line("pages: screens.pages,");
      w.line("...(sampleView !== undefined ? { record: raw.presentation(sampleView) } : {}),");
      w.line("...(sampleCreate !== undefined ? { create: raw.presentation(sampleCreate) } : {}),");
      w.line("...(sampleUpdate !== undefined ? { update: raw.presentation(sampleUpdate) } : {}),");
    }, "});");
  });

  w.blank();
  w.block(
    `function resolveUi(screens: ${screensConfigType}<${screensModelType}>): ${fullUiMapType} {`,
    () => {
      if (customComponents !== undefined) {
        w.line(`return { ...${customComponents}, ...(screens.parts ?? {}) } as ${fullUiMapType};`);
      } else {
        w.line(
          `return { ...${defaultComponents!}, DataGrid: ${defaultDataGrid!}, ...(screens.parts ?? {}) } as ${fullUiMapType};`,
        );
      }
    },
  );

  w.blank();
  w.block(
    `function boundComponentFor(screens: ${screensConfigType}<${screensModelType}>, place: ${routePlaceType}): ((props: ScreenRouteProps) => ${reactNode}) | undefined {`,
    () => {
      w.line("const entry = screens.pages?.[place];");
      w.line('if (typeof entry === "function") return entry as (props: ScreenRouteProps) => ' + reactNode + ";");
      w.block('if (typeof entry === "object" && entry !== null && typeof entry.component === "function") {', () => {
        w.line(`return entry.component as (props: ScreenRouteProps) => ${reactNode};`);
      });
      w.line("return undefined;");
    },
  );

  // Generated derived-screen components (when mode === "generated")
  const generatedDispatchers: Array<{ qualifier: string; listFn: string; viewFn: string; createFn?: string; updateFn?: string }> = [];
  if (mode === "generated") {
    for (const obj of model.objects) {
      generatedDispatchers.push(writeObjectDerivedScreens(w, obj, ctx, {
        partStateFromResult: () => w.use("partStateFromResult", "@metaobjectsdev/runtime-web"),
        parts: parts(obj),
        reactElement,
        reactNode,
        recordKeyType,
        routePlaceType,
        screenWordKeyType,
      }));
    }
  }

  // Breadcrumb + parent place helpers
  w.blank();
  w.block(
    `function breadcrumbsFor(resolved: ${resolvedPlaceType}<${routePlaceType}>, open: ${webOpenType}<${routePlaceType}>, words: ${wordsLookupType}<${screenWordKeyType}>): { readonly items: ${uiBreadcrumbItemType}<${routePlaceType}>[]; readonly back?: (() => void) | undefined } {`,
    () => {
      w.line(`const meta = ${placesConst}[resolved.place];`);
      w.line("if (meta.object === null) return { items: [] };");
      w.line(`const listPlace = (\`\${meta.object}.list\`) as ${routePlaceType};`);
      w.line(`const viewPlace = (\`\${meta.object}.view\`) as ${routePlaceType};`);
      w.line(`const listLabel = words(${placesConst}[listPlace].wordKey);`);
      w.block('if (meta.kind === "view" || meta.kind === "create") {', () => {
        w.block("return {", () => {
          w.block("items: [", () => {
            w.line("{ place: listPlace, label: listLabel, href: open.href(listPlace), onSelect: () => open(listPlace) },");
            w.line("{ place: resolved.place, label: words(meta.wordKey) },");
          }, "],");
          w.line("back: () => open(listPlace),");
        }, "};");
      });
      w.block('if (meta.kind === "update" && resolved.key !== undefined) {', () => {
        w.block("return {", () => {
          w.block("items: [", () => {
            w.line("{ place: listPlace, label: listLabel, href: open.href(listPlace), onSelect: () => open(listPlace) },");
            w.line(
              "{ place: viewPlace, label: words(" + placesConst + "[viewPlace].wordKey), href: open.href(viewPlace, resolved.key), onSelect: () => open(viewPlace, resolved.key) },",
            );
            w.line("{ place: resolved.place, label: words(meta.wordKey) },");
          }, "],");
          w.line("back: () => open(viewPlace, resolved.key),");
        }, "};");
      });
      w.line("return { items: [] };");
    },
  );

  // Default derived dispatcher
  w.blank();
  w.block(
    `function renderGeneratedDerived(resolved: ${resolvedPlaceType}<${routePlaceType}>, ctx: DerivedScreenContext): ${reactNode} {`,
    () => {
      if (mode !== "generated" || generatedDispatchers.length === 0) {
        w.line("const title = ctx.words(" + placesConst + "[resolved.place].wordKey);");
        w.line(
          'return <ctx.ui.Notice tone="warning" title={title} message="No component is bound for this place." />;',
        );
        return;
      }
      w.line(`const meta = ${placesConst}[resolved.place];`);
      w.block("switch (meta.object) {", () => {
        for (const d of generatedDispatchers) {
          w.block(`case ${str(d.qualifier)}: {`, () => {
            w.line(`if (meta.kind === "list") return <${d.listFn} place={resolved.place} ctx={ctx} />;`);
            w.line(`if (meta.kind === "view") return <${d.viewFn} place={resolved.place} recordKey={resolved.key} ctx={ctx} />;`);
            if (d.createFn !== undefined) {
              w.line(`if (meta.kind === "create") return <${d.createFn} place={resolved.place} presentation={resolved.presentation} ctx={ctx} />;`);
            }
            if (d.updateFn !== undefined) {
              w.line(`if (meta.kind === "update") return <${d.updateFn} place={resolved.place} recordKey={resolved.key} presentation={resolved.presentation} ctx={ctx} />;`);
            }
            w.line("break;");
          }, "}");
        }
      });
      w.line(`return <ctx.ui.Notice tone="warning" title="Not found" message={\`No screen for \${resolved.place}.\`} />;`);
    },
  );

  // `<ScreensApp>`
  w.blank();
  w.doc(
    "Model-driven application shell: renders the frame menu from `app.client @shell`,",
    "enforces `canOpen(place)` on the menu and every route, and dispatches each addressable",
    "place to its bound `screens.pages` component or generated list / record / form screen.",
  );
  w.block(`export function ScreensApp(props: ScreensAppProps): ${reactElement} {`, () => {
    w.line(`const open = ${useMemo}(() => resolveAppOpen(props.screens), [props.screens]);`);
    w.line(`const words = ${useMemo}(() => ${createAppWords}({ words: props.screens.words }), [props.screens.words]);`);
    w.line(`const ui = ${useMemo}(() => resolveUi(props.screens), [props.screens]);`);
    w.line(`const [address, setAddress] = ${useState}<string>(() => open.address.current());`);

    w.block(`${useEffect}(() => {`, () => {
      w.line("setAddress(open.address.current());");
      w.line("return open.address.subscribe?.((next) => setAddress(next));");
    }, "}, [open]);");

    w.line(`const parsed = ${useMemo}(() => open.parse(address), [open, address]);`);
    w.line(
      `const landing = ${useMemo}(() => ${landingPlace}({ frame: props.frame, can: props.screens.can, pages: props.screens.pages }), [props.frame, props.screens.can, props.screens.pages]);`,
    );

    w.line('const pathname = address.split("?")[0] ?? "/";');
    w.line('const isRoot = pathname === "" || pathname === "/";');
    w.line(
      `const resolved: ${resolvedPlaceType}<${routePlaceType}> | null = parsed ?? (isRoot && landing !== undefined ? { place: landing, kind: ${placesConst}[landing].kind === "view" ? "record" : (${placesConst}[landing].kind as "list" | "create" | "update" | "page"), presentation: open.presentation(landing) } : null);`,
    );

    w.block(`${useEffect}(() => {`, () => {
      w.block("if (parsed === null && isRoot && landing !== undefined) {", () => {
        w.line("open(landing, undefined, undefined, { replace: true });");
      });
    }, "}, [parsed, isRoot, landing, open]);");

    w.block(`const menu = ${useMemo}(() => [`, () => {
      w.line(`...${buildMenu}({ frame: props.frame, can: props.screens.can, open, pages: props.screens.pages, currentPlace: resolved?.place, words }),`);
      w.line("...(props.extraMenuItems ?? []),");
    }, "], [props.frame, props.screens.can, open, props.screens.pages, resolved?.place, words, props.extraMenuItems]);");

    w.line(
      `const effectiveScreens = ${useMemo}(() => ({ ...props.screens, open }), [props.screens, open]);`,
    );
    w.block(`const derivedCtx: DerivedScreenContext = ${useMemo}(() => ({`, () => {
      w.line("open,");
      w.line("words,");
      w.line(`canOpen: (p) => ${canOpen}(p, props.screens.can),`);
      w.line(`canDelete: (o) => ${canDeleteObject}(o, props.screens.can),`);
      w.line("ui,");
    }, "}), [open, words, props.screens.can, ui]);");

    w.line(`let content: ${reactNode};`);
    w.line(`let crumbs: { readonly items: ${uiBreadcrumbItemType}<${routePlaceType}>[]; readonly back?: (() => void) | undefined } = { items: [] };`);
    w.block("if (resolved === null) {", () => {
      w.block("if (isRoot && landing === undefined) {", () => {
        w.line('content = <ui.Notice tone="error" title="Not allowed" message="You do not have permission to open any page in this application." />;');
      });
      w.block("else {", () => {
        w.line('content = <ui.Notice tone="warning" title="Not found" message={`No route matches "${pathname}".`} />;');
      });
    });
    w.block(`else if (!${canOpen}(resolved.place, props.screens.can)) {`, () => {
      w.line(`const deniedTitle = words(${placesConst}[resolved.place].wordKey);`);
      w.line('content = <ui.Notice tone="error" title="Not allowed" message={`You do not have permission to open ${deniedTitle}.`} />;');
    });
    w.block("else {", () => {
      w.line("crumbs = breadcrumbsFor(resolved, open, words);");
      w.line("const Bound = boundComponentFor(props.screens, resolved.place);");
      w.block("if (Bound !== undefined) {", () => {
        w.line("content = <Bound place={resolved.place} recordKey={resolved.key} values={resolved.values} filter={resolved.filter} />;");
      });
      w.block("else if (props.renderDerived !== undefined) {", () => {
        w.line("content = props.renderDerived(resolved, derivedCtx);");
      });
      w.block("else {", () => {
        w.line("content = renderGeneratedDerived(resolved, derivedCtx);");
      });
    });

    w.block("return (", () => {
      w.block(`<${screensProvider}<${screensModelType}> screens={effectiveScreens}>`, () => {
        w.open("<ui.Frame");
        w.line("title={props.title}");
        w.line(`menu={menu as readonly ${uiMenuItemType}[]}`);
        w.line("currentPlace={resolved?.place}");
        w.line(`onNavigate={(place) => open(place as ${routePlaceType})}`);
        w.line(`breadcrumbs={crumbs.items.length > 0 ? (crumbs.items as readonly ${uiBreadcrumbItemType}[]) : undefined}`);
        w.line("onBack={crumbs.back}");
        w.line("headerActions={props.headerActions}");
        w.reopen(">");
        w.line("{content}");
        w.close("</ui.Frame>");
      }, `</${screensProvider}>`);
    }, ");");
  });
}

/** The parts the other generators already write whole for one object, which its screens show. */
interface GeneratedParts {
  /** `<Entity>List` of the grid generator: reads its rows, and offers New and the row click. */
  readonly list: boolean;
  /** `<Entity>Record` of the record generator: reads its record, sections and related lists. */
  readonly record: boolean;
  /** `<Entity>Form` loads, validates and saves by itself, and shows its own refusals. */
  readonly form: boolean;
}

function writeObjectDerivedScreens(
  w: TsWriter,
  obj: ScreensObjectInfo,
  ctx: RenderContext,
  refs: {
    partStateFromResult: () => string;
    parts: GeneratedParts;
    reactElement: string;
    reactNode: string;
    recordKeyType: string;
    routePlaceType: string;
    screenWordKeyType: string;
  },
): { qualifier: string; listFn: string; viewFn: string; createFn?: string; updateFn?: string } {
  const id = safeIdent(obj.qualifier);
  const entitySpec = barrelModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, obj.pkg, obj.name, ctx.extStyle);
  const hooksOwner = obj.isTphSubtype && obj.tphBaseName !== undefined ? obj.tphBaseName : obj.name;
  const hooksSpec = barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${hooksOwner}.hooks`, ctx.extStyle);
  const { parts } = refs;
  // The detail hook feeds the record drawn here and the values of a form that does not load itself.
  const readsDetail = !parts.record || (!parts.form && obj.hasForm && !obj.isProjection && !obj.isAppendOnly);
  const useDetail = obj.hasItemRoute && readsDetail ? w.use(obj.detailHookName, hooksSpec, `use${id}Detail`) : undefined;

  const listComp = parts.list
    ? w.use(`${obj.name}List`, barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${obj.name}.columns`, ctx.extStyle), `${id}List`)
    : undefined;
  const recordComp = parts.record
    ? w.use(`${obj.name}Record`, barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${obj.name}.record`, ctx.extStyle), `${id}Record`)
    : undefined;
  const useRecord = parts.record
    ? w.use(`use${obj.name}Record`, barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${obj.name}.record`, ctx.extStyle), `use${id}Record`)
    : undefined;
  const useGridDataGrid = !parts.list && obj.hasDataGrid && !obj.isTphSubtype;
  const gridCap = useGridDataGrid ? capitalize(obj.defaultGridName!) : "";
  const lcName = obj.name.charAt(0).toLowerCase() + obj.name.slice(1);
  const useGridHook = useGridDataGrid
    ? w.use(`use${obj.name}${gridCap}Grid`, barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${obj.name}.grid`, ctx.extStyle), `use${id}Grid`)
    : undefined;
  const gridColumns = useGridDataGrid
    ? w.use(`${lcName}${gridCap}Columns`, barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${obj.name}.columns`, ctx.extStyle), `${id}Columns`)
    : undefined;
  const gridConfig = useGridDataGrid
    ? w.use(`${lcName}${gridCap}Grid`, barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${obj.name}.columns`, ctx.extStyle), `${id}GridConfig`)
    : undefined;
  const useListHook = !parts.list && !useGridDataGrid ? w.use(obj.listHookName, hooksSpec, `use${id}List`) : undefined;

  const canCreate = !obj.isProjection && obj.hasForm;
  const canUpdate = !obj.isProjection && !obj.isAppendOnly && obj.hasForm;
  const canDelete = !obj.isProjection && !obj.isAppendOnly;

  const formSpec = canCreate ? barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${obj.name}.form`, ctx.extStyle) : undefined;
  const formComp = canCreate ? w.use(`${obj.name}Form`, formSpec!, `${id}Form`) : undefined;
  const drawsRow = !parts.list || (!parts.record && obj.hasItemRoute) || (!parts.form && canCreate);
  const rowType = drawsRow ? w.useType(obj.name, entitySpec, `${id}Row`) : "never";
  const useQueryClient = parts.form && canCreate ? w.use("useQueryClient", "@tanstack/react-query") : undefined;
  const insertType = !parts.form && canCreate ? w.useType(`${obj.name}Insert`, entitySpec, `${id}Insert`) : undefined;
  const updateType = !parts.form && canUpdate ? w.useType(`${obj.name}Update`, entitySpec, `${id}Update`) : undefined;
  const useCreate = !parts.form && canCreate ? w.use(`useCreate${obj.name}`, hooksSpec, `useCreate${id}`) : undefined;
  const useUpdate = !parts.form && canUpdate ? w.use(`useUpdate${obj.name}`, hooksSpec, `useUpdate${id}`) : undefined;
  const useDelete = canDelete ? w.use(`useDelete${obj.name}`, hooksSpec, `useDelete${id}`) : undefined;

  const listFn = `${id}GeneratedList`;
  const viewFn = `${id}GeneratedRecord`;
  const createFn = canCreate ? `${id}GeneratedCreate` : undefined;
  const updateFn = canUpdate ? `${id}GeneratedUpdate` : undefined;

  const listPlaceStr = str(`${obj.qualifier}.list`);
  const viewPlaceStr = str(`${obj.qualifier}.view`);
  const createPlaceStr = str(`${obj.qualifier}.create`);
  const updatePlaceStr = str(`${obj.qualifier}.update`);

  const parseKeyExpr = (varName: string): string =>
    obj.pkType === "number" ? `Number(${varName})` : `String(${varName})`;

  // 1. List screen (row -> record, list -> create)
  w.blank();
  w.block(
    `function ${listFn}({ place, ctx }: { readonly place: ${refs.routePlaceType}; readonly ctx: DerivedScreenContext }): ${refs.reactElement} {`,
    () => {
      w.line(`const title = ctx.words(\`\${place}.title\` as ${refs.screenWordKeyType});`);
      if (listComp !== undefined) {
        w.line(`return <ctx.ui.Page title={title}><${listComp} /></ctx.ui.Page>;`);
        return;
      }
      if (canCreate) {
        w.line(`const allowCreate = ctx.canOpen(${createPlaceStr});`);
        w.line(
          `const createAction = allowCreate ? <ctx.ui.Button type="button" variant="primary" onClick={() => ctx.open(${createPlaceStr})}>{ctx.words(${str(`${obj.qualifier}.create.title`)})}</ctx.ui.Button> : undefined;`,
        );
      }
      if (useGridDataGrid) {
        w.line(`const grid = ${useGridHook!}();`);
        w.block("return (", () => {
          w.block(`<ctx.ui.Page title={title}${canCreate ? " actions={createAction}" : ""}>`, () => {
            w.line(
              `<ctx.ui.DataGrid {...grid} columns={${gridColumns!}} grid={${gridConfig!}} onRowClick={(row) => ctx.open(${viewPlaceStr}, (row as ${rowType}).${obj.pkField} as ${refs.recordKeyType})} />`,
            );
          }, "</ctx.ui.Page>");
        }, ");");
      } else {
        w.line(`const query = ${useListHook!}();`);
        w.line(`const state = ${refs.partStateFromResult()}(query);`);
        w.block("return (", () => {
          w.block(`<ctx.ui.Page title={title}${canCreate ? " actions={createAction}" : ""}>`, () => {
            w.line('{state.status === "reading" && <ctx.ui.Notice tone="info" message="Loading…" />}');
            w.line('{state.status === "refused" && <ctx.ui.Notice tone="error" title="Not allowed" message={state.reason} />}');
            w.line('{state.status === "failed" && <ctx.ui.Notice tone="error" title="Error" message={state.message} />}');
            w.block('{state.status === "ready" && (', () => {
              w.block('<table className="metaobjects-table">', () => {
                w.block("<thead><tr>", () => {
                  for (const f of obj.listFields) {
                    w.line(`<th>${f.label}</th>`);
                  }
                }, "</tr></thead>");
                w.block("<tbody>", () => {
                  w.block("{state.data.map((row) => (", () => {
                    w.block(
                      `<tr key={String((row as ${rowType}).${obj.pkField})} onClick={() => ctx.open(${viewPlaceStr}, (row as ${rowType}).${obj.pkField} as ${refs.recordKeyType})} style={{ cursor: "pointer" }}>`,
                      () => {
                        for (const f of obj.listFields) {
                          w.line(`<td>{formatFieldValue((row as ${rowType}).${f.name})}</td>`);
                        }
                      },
                      "</tr>",
                    );
                  }, "))}");
                }, "</tbody>");
              }, "</table>");
            }, ")}");
          }, "</ctx.ui.Page>");
        }, ");");
      }
    },
  );

  // 2. Record screen (record -> edit, deleted -> list)
  w.blank();
  w.block(
    `function ${viewFn}({ place, recordKey, ctx }: { readonly place: ${refs.routePlaceType}; readonly recordKey?: ${refs.recordKeyType} | undefined; readonly ctx: DerivedScreenContext }): ${refs.reactElement} {`,
    () => {
      if (!obj.hasItemRoute) {
        w.line(`return <ctx.ui.Notice tone="warning" title="Not found" message="This view has no single-record route." />;`);
        return;
      }
      w.line(`const title = ctx.words(\`\${place}.title\` as ${refs.screenWordKeyType});`);
      w.line("const hasKey = recordKey !== undefined;");
      w.line(`const id = hasKey ? ${parseKeyExpr("recordKey")} : (${obj.pkType === "number" ? "0" : '""'});`);
      if (obj.pkType === "number") {
        w.line("const validKey = hasKey && Number.isFinite(id);");
      } else {
        w.line("const validKey = hasKey && id.length > 0;");
      }
      w.line(`const query = ${useRecord ?? useDetail!}(id, { enabled: validKey });`);
      if (canDelete) {
        w.line(`const del = ${useDelete!}();`);
      }
      w.line('if (!validKey) return <ctx.ui.Notice tone="warning" title="Not found" message="Missing record key." />;');
      w.line(useRecord !== undefined ? "const state = query.state;" : `const state = ${refs.partStateFromResult()}(query);`);
      w.line('if (state.status === "reading") return <ctx.ui.Notice tone="info" message="Loading…" />;');
      w.line('if (state.status === "gone") return <ctx.ui.Notice tone="warning" title="Not found" message="Record not found." />;');
      w.line('if (state.status === "refused") return <ctx.ui.Notice tone="error" title="Not allowed" message={state.reason} />;');
      w.line('if (state.status === "failed") return <ctx.ui.Notice tone="error" title="Error" message={state.message} />;');
      w.line(useRecord !== undefined ? "const record = state.data;" : `const record = state.data as ${rowType};`);
      if (recordComp === undefined) {
        w.block("const fields = [", () => {
          for (const f of obj.viewFields) {
            w.line(
              `{ key: ${str(f.name)}, label: ${str(f.label)}, value: formatFieldValue(record.${f.name}) },`,
            );
          }
        }, "];");
      }
      if (canUpdate || canDelete) {
        w.line(`const allowUpdate = ${canUpdate ? `ctx.canOpen(${updatePlaceStr})` : "false"};`);
        w.line(`const allowDelete = ${canDelete ? `ctx.canDelete(${str(obj.qualifier)})` : "false"};`);
        w.block("const actions = (allowUpdate || allowDelete) ? (", () => {
          w.block("<>", () => {
            if (canUpdate) {
              w.line(
                `{allowUpdate && <ctx.ui.Button type="button" variant="primary" onClick={() => ctx.open(${updatePlaceStr}, recordKey)}>{ctx.words(${str(`${obj.qualifier}.update.title`)})}</ctx.ui.Button>}`,
              );
            }
            if (canDelete) {
              w.block("{allowDelete && (", () => {
                w.open("<ctx.ui.Action");
                w.line('name="delete"');
                w.line('label="Delete"');
                w.line('variant="danger"');
                w.line(`confirm={ctx.words(${str(`${obj.qualifier}.delete.confirm`)}, record)}`);
                w.line("pending={del.isPending}");
                w.line("refusal={del.error?.message}");
                w.line(`onRun={() => void del.mutateAsync(id).then(() => ctx.open(${listPlaceStr}, undefined, undefined, { replace: true }), () => undefined)}`);
                w.close("/>");
              }, ")}");
            }
          }, "</>");
        }, ") : undefined;");
      }
      if (recordComp !== undefined) {
        w.line(`return <${recordComp} id={id} record={record} title={title}${canUpdate || canDelete ? " actions={actions}" : ""} />;`);
        return;
      }
      w.line(
        `return <ctx.ui.Record entity=${str(obj.name)} title={title} fields={fields}${canUpdate || canDelete ? " actions={actions}" : ""} />;`,
      );
    },
  );

  // 3. Create screen (saved -> record)
  if (canCreate && createFn !== undefined) {
    w.blank();
    w.block(
      `function ${createFn}({ place, presentation, ctx }: { readonly place: ${refs.routePlaceType}; readonly presentation: "page" | "panel"; readonly ctx: DerivedScreenContext }): ${refs.reactElement} {`,
      () => {
        w.line(`const title = ctx.words(\`\${place}.title\` as ${refs.screenWordKeyType});`);
        w.line(parts.form ? `const queryClient = ${useQueryClient!}();` : `const create = ${useCreate!}();`);
        w.block(`const form = (`, () => {
          w.open(`<${formComp!}`);
          w.line('submitLabel="Create"');
          w.line(parts.form
            ? `onDone={(saved) => { void queryClient.invalidateQueries(); if (presentation === "panel") { ctx.open(${listPlaceStr}, undefined, undefined, { replace: true }); } else { ctx.open(${viewPlaceStr}, saved.${obj.pkField} as ${refs.recordKeyType}, undefined, { replace: true }); } }}`
            : `onSubmit={(values) => create.mutateAsync(values as ${insertType!}).then((created) => { const nextKey = (created as ${rowType}).${obj.pkField} as ${refs.recordKeyType}; if (presentation === "panel") { ctx.open(${listPlaceStr}, undefined, undefined, { replace: true }); } else { ctx.open(${viewPlaceStr}, nextKey, undefined, { replace: true }); } }, () => undefined)}`,
          );
          w.close("/>");
        }, ");");
        w.block('if (presentation === "panel") {', () => {
          w.block("return (", () => {
            w.block("<>", () => {
              w.line(`<${listFn} place={${listPlaceStr}} ctx={ctx} />`);
              w.block(`<ctx.ui.Panel title={title} onClose={() => ctx.open(${listPlaceStr})}${parts.form ? "" : " error={create.error?.message}"}>`, () => {
                w.line("{form}");
              }, "</ctx.ui.Panel>");
            }, "</>");
          }, ");");
        });
        w.block("return (", () => {
          w.block("<ctx.ui.Page title={title}>", () => {
            if (!parts.form) w.line('{create.error !== null && <ctx.ui.Notice tone="error" message={create.error.message} />}');
            w.line("{form}");
          }, "</ctx.ui.Page>");
        }, ");");
      },
    );
  }

  // 4. Update screen (saved -> record)
  if (canUpdate && updateFn !== undefined && obj.hasItemRoute) {
    w.blank();
    w.block(
      `function ${updateFn}({ place, recordKey, presentation, ctx }: { readonly place: ${refs.routePlaceType}; readonly recordKey?: ${refs.recordKeyType} | undefined; readonly presentation: "page" | "panel"; readonly ctx: DerivedScreenContext }): ${refs.reactElement} {`,
      () => {
        w.line(`const title = ctx.words(\`\${place}.title\` as ${refs.screenWordKeyType});`);
        w.line("const hasKey = recordKey !== undefined;");
        w.line(`const id = hasKey ? ${parseKeyExpr("recordKey")} : (${obj.pkType === "number" ? "0" : '""'});`);
        if (obj.pkType === "number") {
          w.line("const validKey = hasKey && Number.isFinite(id);");
        } else {
          w.line("const validKey = hasKey && id.length > 0;");
        }
        if (!parts.form) w.line(`const query = ${useDetail!}(id, { enabled: validKey });`);
        w.line(parts.form ? `const queryClient = ${useQueryClient!}();` : `const update = ${useUpdate!}();`);
        w.line('if (!validKey) return <ctx.ui.Notice tone="warning" title="Not found" message="Missing record key." />;');
        if (!parts.form) {
          w.line(`const state = ${refs.partStateFromResult()}(query);`);
          w.line('if (state.status === "reading") return <ctx.ui.Notice tone="info" message="Loading…" />;');
          w.line('if (state.status === "gone") return <ctx.ui.Notice tone="warning" title="Not found" message="Record not found." />;');
          w.line('if (state.status === "refused") return <ctx.ui.Notice tone="error" title="Not allowed" message={state.reason} />;');
          w.line('if (state.status === "failed") return <ctx.ui.Notice tone="error" title="Error" message={state.message} />;');
        }
        w.block("const form = (", () => {
          w.open(`<${formComp!}`);
          if (parts.form) {
            w.line('mode="update"');
            w.line("id={id}");
          } else {
            w.line(`defaultValues={state.data as ${rowType}}`);
          }
          w.line('submitLabel="Save"');
          w.line(parts.form
            ? `onDone={() => { void queryClient.invalidateQueries(); ctx.open(${viewPlaceStr}, recordKey, undefined, { replace: true }); }}`
            : `onSubmit={(values) => update.mutateAsync({ id, input: values as ${updateType!} }).then(() => { ctx.open(${viewPlaceStr}, recordKey, undefined, { replace: true }); }, () => undefined)}`,
          );
          w.close("/>");
        }, ");");
        w.block('if (presentation === "panel") {', () => {
          w.block("return (", () => {
            w.block(`<ctx.ui.Panel title={title} onClose={() => ctx.open(${viewPlaceStr}, recordKey)}${parts.form ? "" : " error={update.error?.message}"}>`, () => {
              w.line("{form}");
            }, "</ctx.ui.Panel>");
          }, ");");
        });
        w.block("return (", () => {
          w.block("<ctx.ui.Page title={title}>", () => {
            if (!parts.form) w.line('{update.error !== null && <ctx.ui.Notice tone="error" message={update.error.message} />}');
            w.line("{form}");
          }, "</ctx.ui.Page>");
        }, ");");
      },
    );
  }

  return {
    qualifier: obj.qualifier,
    listFn,
    viewFn,
    ...(createFn !== undefined ? { createFn } : {}),
    ...(updateFn !== undefined ? { updateFn } : {}),
  };
}
