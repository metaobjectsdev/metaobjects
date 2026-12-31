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
  memberAccess,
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

const RUNTIME_WEB = "@metaobjectsdev/runtime-web";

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

  const drawsRowsHere = mode === "generated" && model.objects.some((obj) => {
    const { parts, useGridDataGrid } = objectScreenWiring(model, obj, opts);
    return (!parts.list && !useGridDataGrid) || (!parts.record && obj.hasItemRoute);
  });
  const recordKeyType = w.useType("RecordKey", RUNTIME_WEB);
  const uiBreadcrumbItemType = w.useType("UiBreadcrumbItem", RUNTIME_WEB);
  const uiMenuItemType = w.useType("UiMenuItem", RUNTIME_WEB);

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
  const screenWordRecordsType = w.useType("ScreenWordRecords", placesSpec);
  const screensModelType = w.useType("ScreensModel", placesSpec);
  const screensConfigType = `${w.useType("ScreensConfig", RUNTIME_WEB)}<${screensModelType}>`;
  const wordsLookupType = `${w.useType("WordsLookup", RUNTIME_WEB)}<${screenWordKeyType}, ${screenWordRecordsType}>`;
  const webOpenType = `${w.useType("WebOpen", RUNTIME_WEB)}<${routePlaceType}>`;
  const resolvedPlaceType = `${w.useType("ResolvedPlace", RUNTIME_WEB)}<${routePlaceType}>`;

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
    w.line(`readonly open: ${webOpenType};`);
    w.line(`readonly words: ${wordsLookupType};`);
    w.line(`readonly canOpen: (place: ${routePlaceType}) => boolean;`);
    w.line("readonly canDelete: (object: string) => boolean;");
    w.line(`readonly ui: ${fullUiMapType};`);
  });

  w.blank();
  w.block("export interface ScreensAppProps {", () => {
    w.line(`readonly screens: ${screensConfigType};`);
    w.line(`readonly frame?: ${frameNameType} | undefined;`);
    w.line("readonly title?: string | undefined;");
    w.line(`readonly headerActions?: ${reactNode};`);
    w.line(
      `readonly renderDerived?: ((resolved: ${resolvedPlaceType}, ctx: DerivedScreenContext) => ${reactNode}) | undefined;`,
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
  w.block(`function resolveAppOpen(screens: ${screensConfigType}): ${webOpenType} {`, () => {
    w.line(`const raw = screens.open as ${webOpenType} | undefined;`);
    w.line(
      'const isWeb = raw !== undefined && typeof raw.parse === "function" && typeof raw.presentation === "function" && "address" in raw;',
    );
    w.line("if (!isWeb) return " + createAppOpen + "({ pages: screens.pages });");
    const samples = [["View", "record"], ["Create", "create"], ["Update", "update"]] as const;
    for (const [name] of samples) {
      w.line(`const sample${name} = ${routePlacesConst}.find((p) => ${placesConst}[p].kind === "${name.toLowerCase()}");`);
    }
    w.block(`return ${createAppOpen}({`, () => {
      w.line("address: raw.address,");
      w.line("pages: screens.pages,");
      for (const [name, option] of samples) {
        w.line(`...(sample${name} !== undefined ? { ${option}: raw.presentation(sample${name}) } : {}),`);
      }
    }, "});");
  });

  w.blank();
  w.block(
    `function resolveUi(screens: ${screensConfigType}): ${fullUiMapType} {`,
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
    `function boundComponentFor(screens: ${screensConfigType}, place: ${routePlaceType}): ((props: ScreenRouteProps) => ${reactNode}) | undefined {`,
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
        partStateFromResult: () => w.use("partStateFromResult", RUNTIME_WEB),
        wiring: objectScreenWiring(model, obj, opts),
        placesConst,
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
    `function breadcrumbsFor(resolved: ${resolvedPlaceType}, open: ${webOpenType}, words: ${wordsLookupType}): { readonly items: ${uiBreadcrumbItemType}<${routePlaceType}>[]; readonly back?: (() => void) | undefined } {`,
    () => {
      w.line(`const meta = ${placesConst}[resolved.place];`);
      w.line("if (meta.object === null) return { items: [] };");
      w.line(`const listPlace = (\`\${meta.object}.list\`) as ${routePlaceType};`);
      w.line(`const viewPlace = (\`\${meta.object}.view\`) as ${routePlaceType};`);
      w.line(`const listLabel = words(${placesConst}[listPlace].wordKey);`);
      const crumbs = (viewLine: string | undefined, back: string): void => {
        w.block("return {", () => {
          w.block("items: [", () => {
            w.line("{ place: listPlace, label: listLabel, href: open.href(listPlace), onSelect: () => open(listPlace) },");
            if (viewLine !== undefined) w.line(viewLine);
            w.line("{ place: resolved.place, label: words(meta.wordKey) },");
          }, "],");
          w.line(`back: () => open(${back}),`);
        }, "};");
      };
      w.block('if (meta.kind === "view" || meta.kind === "create") {', () => crumbs(undefined, "listPlace"));
      w.block('if (meta.kind === "update" && resolved.key !== undefined) {', () =>
        crumbs(
          `{ place: viewPlace, label: words(${placesConst}[viewPlace].wordKey), href: open.href(viewPlace, resolved.key), onSelect: () => open(viewPlace, resolved.key) },`,
          "viewPlace, resolved.key",
        ));
      w.line("return { items: [] };");
    },
  );

  // Default derived dispatcher
  w.blank();
  w.block(
    `function renderGeneratedDerived(resolved: ${resolvedPlaceType}, ctx: DerivedScreenContext): ${reactNode} {`,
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
            const key = " recordKey={resolved.key}";
            const shown = " presentation={resolved.presentation}";
            const prefill = " values={resolved.values}";
            for (const [kind, fn, extra] of [
              ["list", d.listFn, " filter={resolved.filter}"],
              ["view", d.viewFn, key],
              ["create", d.createFn, shown + prefill],
              ["update", d.updateFn, key + shown + prefill],
            ]) {
              if (fn !== undefined) w.line(`if (meta.kind === "${kind}") return <${fn} place={resolved.place}${extra} ctx={ctx} />;`);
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
      `const resolved: ${resolvedPlaceType} | null = parsed ?? (isRoot && landing !== undefined ? { place: landing, kind: ${placesConst}[landing].kind === "view" ? "record" : (${placesConst}[landing].kind as "list" | "create" | "update" | "page"), presentation: open.presentation(landing) } : null);`,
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

function objectScreenWiring(
  model: ScreensPlacesModel,
  obj: ScreensObjectInfo,
  opts: Pick<ScreensRoutesRenderOpts, "hasRecordPart">,
) {
  const parts: GeneratedParts = {
    list: obj.hasListPart,
    record: model.hasGroups && obj.hasItemRoute && opts.hasRecordPart?.(obj) === true,
    form: model.hasWholeForms,
  };
  const useGridDataGrid = !parts.list && obj.hasDataGrid && !obj.isTphSubtype;
  const canCreate = !obj.isProjection && obj.hasForm;
  const canUpdate = canCreate && !obj.isAppendOnly && obj.hasItemRoute;
  const canDelete = !obj.isProjection && !obj.isAppendOnly && obj.hasItemRoute;
  const drawsActions = (canUpdate || canDelete) && !(parts.record && model.hasGroups);
  const hooks = {
    detail: obj.hasItemRoute && (!parts.record || (!parts.form && canUpdate)),
    list: !parts.list && !useGridDataGrid,
    create: !parts.form && canCreate,
    update: !parts.form && canUpdate,
    del: canDelete && drawsActions,
  };
  return { parts, useGridDataGrid, canCreate, canUpdate, canDelete, drawsActions, hooks };
}

/** Stable names of the generators whose modules `screens.places.ts` and `screens.routes.tsx` import. */
export function screensRoutesRequiredGenerators(
  model: ScreensPlacesModel,
  opts: Pick<ScreensRoutesRenderOpts, "derivedScreens" | "hasRecordPart"> = {},
): string[] {
  if (model.objects.length === 0) return [];
  if ((opts.derivedScreens ?? "generated") !== "generated") return ["entity"];
  const needed = new Set<string>(["entity"]);
  for (const obj of model.objects) {
    const { parts, useGridDataGrid, canCreate, hooks } = objectScreenWiring(model, obj, opts);
    if (canCreate) needed.add("form");
    if (parts.list || useGridDataGrid) needed.add("grid");
    if (useGridDataGrid) needed.add("grid-hook");
    if (hooks.detail || hooks.list || hooks.create || hooks.update || hooks.del) needed.add("hooks");
  }
  return ["entity", "form", "grid", "grid-hook", "hooks"].filter((n) => needed.has(n));
}

function writeObjectDerivedScreens(
  w: TsWriter,
  obj: ScreensObjectInfo,
  ctx: RenderContext,
  refs: {
    partStateFromResult: () => string;
    wiring: ReturnType<typeof objectScreenWiring>;
    placesConst: string;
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
  const fileSpec = (part: string, owner = obj.name): string =>
    barrelEntrySpecifier(ctx.outputLayout, obj.pkg, `${owner}.${part}`, ctx.extStyle);
  const hooksSpec = fileSpec("hooks", hooksOwner);
  const { parts, useGridDataGrid, canCreate, canUpdate, canDelete, drawsActions, hooks } = refs.wiring;
  const useIf = (needed: boolean, name: string, spec: string, alias?: string): string | undefined =>
    needed ? w.use(name, spec, alias) : undefined;
  const useTypeIf = (needed: boolean, name: string, spec: string, alias?: string): string | undefined =>
    needed ? w.useType(name, spec, alias) : undefined;
  const useDetail = useIf(hooks.detail, obj.detailHookName, hooksSpec, `use${id}Detail`);

  const listComp = useIf(parts.list, `${obj.name}List`, fileSpec("columns"), `${id}List`);
  const recordComp = useIf(parts.record, `${obj.name}Record`, fileSpec("record"), `${id}Record`);
  const useRecord = useIf(parts.record, `use${obj.name}Record`, fileSpec("record"), `use${id}Record`);
  const gridCap = useGridDataGrid ? capitalize(obj.defaultGridName!) : "";
  const lcName = obj.name.charAt(0).toLowerCase() + obj.name.slice(1);
  const useGridHook = useIf(useGridDataGrid, `use${obj.name}${gridCap}Grid`, fileSpec("grid"), `use${id}Grid`);
  const gridColumns = useIf(useGridDataGrid, `${lcName}${gridCap}Columns`, fileSpec("columns"), `${id}Columns`);
  const gridConfig = useIf(useGridDataGrid, `${lcName}${gridCap}Grid`, fileSpec("columns"), `${id}GridConfig`);
  const useListHook = useIf(hooks.list, obj.listHookName, hooksSpec, `use${id}List`);

  const formComp = useIf(canCreate, `${obj.name}Form`, fileSpec("form"), `${id}Form`);
  const drawsRow = !parts.list || (!parts.record && obj.hasItemRoute) || canCreate;
  const rowType = drawsRow ? w.useType(obj.name, entitySpec, `${id}Row`) : "never";
  const useQueryClient = useIf(parts.form && canCreate, "useQueryClient", "@tanstack/react-query");
  const insertType = useTypeIf(!parts.form && canCreate, `${obj.name}Insert`, entitySpec, `${id}Insert`);
  const updateType = useTypeIf(!parts.form && canUpdate, `${obj.name}Update`, entitySpec, `${id}Update`);
  const useCreate = useIf(hooks.create, `useCreate${obj.name}`, hooksSpec, `useCreate${id}`);
  const useUpdate = useIf(hooks.update, `useUpdate${obj.name}`, hooksSpec, `useUpdate${id}`);
  const useDelete = useIf(hooks.del, `useDelete${obj.name}`, hooksSpec, `useDelete${id}`);

  const listFn = `${id}GeneratedList`;
  const viewFn = `${id}GeneratedRecord`;
  const createFn = canCreate ? `${id}GeneratedCreate` : undefined;
  const updateFn = canUpdate ? `${id}GeneratedUpdate` : undefined;

  const listPlaceStr = str(`${obj.qualifier}.list`);
  const viewPlaceStr = str(`${obj.qualifier}.view`);
  const createPlaceStr = str(`${obj.qualifier}.create`);
  const updatePlaceStr = str(`${obj.qualifier}.update`);

  const writeTitle = (): void => {
    w.line(`const title = ctx.words(\`\${place}.title\` as ${refs.screenWordKeyType});`);
  };
  const useFilterType = (): string => w.useType(`${obj.name}Filter`, entitySpec, `${id}Filter`);
  const valuesProp = "readonly values?: Readonly<Record<string, unknown>> | undefined";
  const initialValues = `initialValues={values as Partial<${rowType}> | undefined}`;
  const writeKey = (): void => {
    const numeric = obj.pkType === "number";
    w.line("const hasKey = recordKey !== undefined;");
    w.line(`const id = hasKey ? ${numeric ? "Number" : "String"}(recordKey) : (${numeric ? "0" : '""'});`);
    w.line(`const validKey = hasKey && ${numeric ? "Number.isFinite(id)" : "id.length > 0"};`);
  };
  const loading = '<ctx.ui.Notice tone="info" message="Loading…" />';
  const refused = '<ctx.ui.Notice tone="error" title="Not allowed" message={state.reason} />';
  const failed = '<ctx.ui.Notice tone="error" title="Error" message={state.message} />';
  const notFound = (message: string): string => `<ctx.ui.Notice tone="warning" title="Not found" message="${message}" />`;
  const writeUnreadStates = (): void => {
    const states = [["reading", loading], ["gone", notFound("Record not found.")], ["refused", refused], ["failed", failed]];
    for (const [status, notice] of states) w.line(`if (state.status === "${status}") return ${notice};`);
  };
  const replaceWith = (place: string, key: string): string => `ctx.open(${place}, ${key}, undefined, { replace: true });`;
  /** After a create: a panel goes back to its list, a page goes on to the new record. */
  const openCreated = (key: string): string =>
    `if (presentation === "panel") { ${replaceWith(listPlaceStr, "undefined")} } else { ${replaceWith(viewPlaceStr, key)} }`;
  /** `form` in a panel or on a page; `save` is the mutation of a form that does not save itself. */
  const writeFormShell = (save: string, closeTo: string, showsList: boolean): void => {
    const writePanel = (): void => {
      w.block(`<ctx.ui.Panel title={title} onClose={() => ctx.open(${closeTo})}${parts.form ? "" : ` error={${save}.error?.message}`}>`, () => {
        w.line("{form}");
      }, "</ctx.ui.Panel>");
    };
    w.block('if (presentation === "panel") {', () => {
      w.block("return (", () => {
        if (!showsList) return writePanel();
        w.block("<>", () => {
          w.line(`<${listFn} place={${listPlaceStr}} ctx={ctx} />`);
          writePanel();
        }, "</>");
      }, ");");
    });
    w.block("return (", () => {
      w.block("<ctx.ui.Page title={title}>", () => {
        if (!parts.form) w.line(`{${save}.error !== null && <ctx.ui.Notice tone="error" message={${save}.error.message} />}`);
        w.line("{form}");
      }, "</ctx.ui.Page>");
    }, ");");
  };

  // 1. List screen (row -> record, list -> create)
  w.blank();
  w.block(
    `function ${listFn}({ place, filter, ctx }: { readonly place: ${refs.routePlaceType}; readonly filter?: Readonly<Record<string, unknown>> | undefined; readonly ctx: DerivedScreenContext }): ${refs.reactElement} {`,
    () => {
      writeTitle();
      if (listComp !== undefined) {
        const groupType = w.useType(`${obj.name}ListGroupName`, fileSpec("columns"), `${id}ListGroupName`);
        w.line(`return <ctx.ui.Page title={title}><${listComp} group={${refs.placesConst}[place].group as ${groupType}} filter={filter as ${useFilterType()} | undefined} /></ctx.ui.Page>;`);
        return;
      }
      if (canCreate) {
        w.line(`const allowCreate = ctx.canOpen(${createPlaceStr});`);
        w.line(
          `const createAction = allowCreate ? <ctx.ui.Button type="button" variant="primary" onClick={() => ctx.open(${createPlaceStr})}>{ctx.words(${str(`${obj.qualifier}.create.title`)})}</ctx.ui.Button> : undefined;`,
        );
      }
      if (useGridDataGrid) {
        w.line(`const grid = ${useGridHook!}(filter !== undefined ? { filter: filter as ${useFilterType()} } : undefined);`);
        w.block("return (", () => {
          w.block(`<ctx.ui.Page title={title}${canCreate ? " actions={createAction}" : ""}>`, () => {
            w.line(
              `<ctx.ui.DataGrid {...grid} columns={${gridColumns!}} grid={${gridConfig!}} onRowClick={(row) => ctx.open(${viewPlaceStr}, ${memberAccess(`(row as ${rowType})`, obj.pkField)} as ${refs.recordKeyType})} />`,
            );
          }, "</ctx.ui.Page>");
        }, ");");
      } else {
        w.line(`const query = ${useListHook!}(filter as ${useFilterType()} | undefined);`);
        w.line(`const state = ${refs.partStateFromResult()}(query);`);
        w.block("return (", () => {
          w.block(`<ctx.ui.Page title={title}${canCreate ? " actions={createAction}" : ""}>`, () => {
            w.line(`{state.status === "reading" && ${loading}}`);
            w.line(`{state.status === "refused" && ${refused}}`);
            w.line(`{state.status === "failed" && ${failed}}`);
            w.block('{state.status === "ready" && (', () => {
              w.block('<table className="metaobjects-table">', () => {
                w.block("<thead><tr>", () => {
                  for (const f of obj.listFields) {
                    w.line(`<th>{${str(f.label)}}</th>`);
                  }
                }, "</tr></thead>");
                w.block("<tbody>", () => {
                  w.block("{state.data.map((row) => (", () => {
                    w.block(
                      `<tr key={String(${memberAccess(`(row as ${rowType})`, obj.pkField)})} onClick={() => ctx.open(${viewPlaceStr}, ${memberAccess(`(row as ${rowType})`, obj.pkField)} as ${refs.recordKeyType})} style={{ cursor: "pointer" }}>`,
                      () => {
                        for (const f of obj.listFields) {
                          w.line(`<td>{formatFieldValue(${memberAccess(`(row as ${rowType})`, f.name)})}</td>`);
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
        w.line(`return ${notFound("This view has no single-record route.")};`);
        return;
      }
      writeKey();
      w.line(`const query = ${useRecord ?? useDetail!}(id, { enabled: validKey });`);
      if (useDelete !== undefined) {
        w.line(`const del = ${useDelete}();`);
      }
      w.line(`if (!validKey) return ${notFound("Missing record key.")};`);
      w.line(useRecord !== undefined ? "const state = query.state;" : `const state = ${refs.partStateFromResult()}(query);`);
      writeUnreadStates();
      w.line(useRecord !== undefined ? "const record = state.data;" : `const record = state.data as ${rowType};`);
      w.line(
        `const title = place === ${viewPlaceStr} ? ctx.words(${str(`${obj.qualifier}.view.title`)}, record) : ctx.words(\`\${place}.title\` as ${refs.screenWordKeyType});`,
      );
      if (recordComp === undefined) {
        w.block("const fields = [", () => {
          for (const f of obj.viewFields) {
            w.line(
              `{ key: ${str(f.name)}, label: ${str(f.label)}, value: formatFieldValue(${memberAccess("record", f.name)}) },`,
            );
          }
        }, "];");
      }
      if (drawsActions) {
        w.line(`const allowUpdate = ${canUpdate ? `ctx.canOpen(${updatePlaceStr})` : "false"};`);
        w.line(`const allowDelete = ${canDelete ? `ctx.canDelete(${str(obj.qualifier)})` : "false"};`);
        w.block("const actions = (allowUpdate || allowDelete) ? (", () => {
          w.block("<>", () => {
            if (canUpdate) {
              w.line(
                `{allowUpdate && <ctx.ui.Button type="button" variant="primary" onClick={() => ctx.open(${updatePlaceStr}, recordKey)}>{ctx.words(${str(`${obj.qualifier}.update.title`)}, record)}</ctx.ui.Button>}`,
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
        w.line(`return <${recordComp} id={id} record={record} title={title}${drawsActions ? " actions={actions}" : ""} />;`);
        return;
      }
      w.line(
        `return <ctx.ui.Record entity=${str(obj.name)} title={title} fields={fields}${drawsActions ? " actions={actions}" : ""} />;`,
      );
    },
  );

  // 3. Create screen (saved -> record)
  if (canCreate && createFn !== undefined) {
    w.blank();
    w.block(
      `function ${createFn}({ place, presentation, values, ctx }: { readonly place: ${refs.routePlaceType}; readonly presentation: "page" | "panel"; ${valuesProp}; readonly ctx: DerivedScreenContext }): ${refs.reactElement} {`,
      () => {
        writeTitle();
        w.line(parts.form ? `const queryClient = ${useQueryClient!}();` : `const create = ${useCreate!}();`);
        w.block(`const form = (`, () => {
          w.open(`<${formComp!}`);
          w.line('key={values !== undefined ? JSON.stringify(values) : ""}');
          w.line('submitLabel="Create"');
          w.line(initialValues);
          w.line(parts.form
            ? `onDone={(saved) => { void queryClient.invalidateQueries(); ${openCreated(`${memberAccess("saved", obj.pkField)} as ${refs.recordKeyType}`)} }}`
            : `onSubmit={(values) => create.mutateAsync(values as ${insertType!}).then((created) => { const nextKey = ${memberAccess(`(created as ${rowType})`, obj.pkField)} as ${refs.recordKeyType}; ${openCreated("nextKey")} }, () => undefined)}`,
          );
          w.close("/>");
        }, ");");
        writeFormShell("create", listPlaceStr, true);
      },
    );
  }

  // 4. Update screen (saved -> record)
  if (canUpdate && updateFn !== undefined) {
    w.blank();
    w.block(
      `function ${updateFn}({ place, recordKey, presentation, values, ctx }: { readonly place: ${refs.routePlaceType}; readonly recordKey?: ${refs.recordKeyType} | undefined; readonly presentation: "page" | "panel"; ${valuesProp}; readonly ctx: DerivedScreenContext }): ${refs.reactElement} {`,
      () => {
        if (parts.form) writeTitle();
        writeKey();
        if (!parts.form) w.line(`const query = ${useDetail!}(id, { enabled: validKey });`);
        w.line(parts.form ? `const queryClient = ${useQueryClient!}();` : `const update = ${useUpdate!}();`);
        w.line(`if (!validKey) return ${notFound("Missing record key.")};`);
        if (!parts.form) {
          w.line(`const state = ${refs.partStateFromResult()}(query);`);
          writeUnreadStates();
          w.line(
            `const title = place === ${updatePlaceStr} ? ctx.words(${str(`${obj.qualifier}.update.title`)}, state.data as ${rowType}) : ctx.words(\`\${place}.title\` as ${refs.screenWordKeyType});`,
          );
        }
        w.block("const form = (", () => {
          w.open(`<${formComp!}`);
          if (parts.form) {
            w.line('mode="update"');
            w.line("id={id}");
          } else {
            w.line(`defaultValues={state.data as ${rowType}}`);
          }
          w.line(initialValues);
          w.line('submitLabel="Save"');
          w.line(parts.form
            ? `onDone={() => { void queryClient.invalidateQueries(); ${replaceWith(viewPlaceStr, "recordKey")} }}`
            : `onSubmit={(values) => update.mutateAsync({ id, input: values as ${updateType!} }).then(() => { ${replaceWith(viewPlaceStr, "recordKey")} }, () => undefined)}`,
          );
          w.close("/>");
        }, ");");
        writeFormShell("update", `${viewPlaceStr}, recordKey`, false);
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
