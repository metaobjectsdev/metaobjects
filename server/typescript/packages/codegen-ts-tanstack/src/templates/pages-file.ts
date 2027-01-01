// Templates for the generated pages: `<Entity>.pages.tsx` joins the generated list, record and
// form of one entity with the page parts of the browser packages; `screens.table.ts` lists the
// addresses, and `screens.pages.tsx` names the page of each of them.

import {
  GENERATED_EDIT_NOTE,
  GENERATED_HEADER,
  TsWriter,
  arr,
  barrelEntrySpecifier,
  crossEntitySpecifier,
  effectivePackage,
  entityModuleSpecifier,
  jsonNamesMember,
  key,
  props,
  relativeModuleSpecifier,
  str,
  type RenderContext,
  type ScreensObjectInfo,
  type ScreensPlacesModel,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  buildRecordLayout,
  choiceEntriesFor,
  type RelatedListMeta,
} from "@metaobjectsdev/codegen-ts/templates/record-groups";
import { GROUP_NAME_CHOICE, GROUP_NAME_LIST, type MetaObject } from "@metaobjectsdev/metadata";
import { JSON_NAMES_TYPE } from "./json-fetcher.js";

const REACT = "@metaobjectsdev/react";
const RUNTIME_WEB = "@metaobjectsdev/runtime-web";
const TANSTACK = "@metaobjectsdev/tanstack";

/** Which generated parts of an object this run writes, and so which pages it can have. */
export interface PagesOf {
  readonly list: boolean;
  readonly record: boolean;
  readonly create: boolean;
  readonly update: boolean;
}

export type PageKind = keyof PagesOf;

export interface PagesFileRenderOpts {
  /** The pages of any object of the model. */
  readonly pagesOf: (object: ScreensObjectInfo) => PagesOf;
  readonly componentMap?: string | undefined;
  readonly screens?: string | undefined;
}

const PLACE_KINDS: Readonly<Record<PageKind, string>> = {
  list: "list", record: "view", create: "create", update: "update",
};
const COMPONENT_SUFFIX: Readonly<Record<PageKind, string>> = {
  list: "ListPage", record: "RecordPage", create: "CreatePage", update: "UpdatePage",
};
const PAGE_KINDS = Object.keys(PLACE_KINDS) as PageKind[];

export function hasPages(pages: PagesOf): boolean {
  return PAGE_KINDS.some((kind) => pages[kind]);
}

/** The information about `entity` in the screens model. */
export function screensObjectOf(model: ScreensPlacesModel, entity: MetaObject): ScreensObjectInfo | undefined {
  const pkg = effectivePackage(entity);
  return model.objects.find((o) => o.name === entity.name && (o.pkg ?? "") === (pkg ?? ""));
}

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/** Render `<Entity>.pages.tsx`. */
export function renderPagesFile(
  entity: MetaObject,
  model: ScreensPlacesModel,
  ctx: RenderContext,
  opts: PagesFileRenderOpts,
): string {
  const object = screensObjectOf(model, entity);
  if (object === undefined) throw new Error(`screens-pages: ${entity.name} has no screens`);
  const pages = opts.pagesOf(object);
  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entity.fqn()}`,
  );
  const name = entity.name;
  const pkg = effectivePackage(entity);
  const file = (part: string, owner = name, ownerPkg = pkg): string =>
    crossEntitySpecifier(ctx.outputLayout, pkg, ownerPkg, `${owner}.${part}`, ctx.extStyle);
  const entityModule = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, pkg, name, ctx.extStyle);
  const row = w.useType(name, entityModule, `${name}Row`);
  const place = (kind: PageKind): string => str(`${object.qualifier}.${PLACE_KINDS[kind]}`);
  const appModule = (module: string): string => relativeModuleSpecifier(ctx.outputLayout, pkg, module, ctx.extStyle);
  const screens = opts.screens !== undefined ? w.use("screens", appModule(opts.screens), "appScreens") : undefined;
  const ui = opts.componentMap !== undefined ? w.use("components", appModule(opts.componentMap), "ui") : undefined;
  const element = w.useType("ReactElement", "react");
  const titleOf = (kind: PageKind): string | undefined =>
    model.places.find((p) => p.name === `${object.qualifier}.${PLACE_KINDS[kind]}`)?.defaultTitle;

  if (pages.record) {
    const recordPage = w.use("RecordPage", REACT);
    const record = w.use(`${name}Record`, file("record"));
    const recordProps = w.useType(`${name}RecordProps`, file("record"));
    const slots = w.useType("RecordPageSlots", REACT);
    const recordKey = w.useType("RecordKey", RUNTIME_WEB);
    const layout = buildRecordLayout(entity, ctx);
    // A related list inside a section belongs to that section; one of its own is a tab.
    const related = layout.blocks.flatMap((b) => (b.kind === "relatedList" ? [b.spec] : []));
    const partOf = (spec: RelatedListMeta): { list: string; props: string } | undefined => {
      const child = screensObjectOf(model, spec.target);
      if (spec.kind !== "oneToMany" || child === undefined || !opts.pagesOf(child).list) return undefined;
      const from = file("columns", spec.target.name, effectivePackage(spec.target));
      return { list: w.use(`${child.name}List`, from), props: w.useType(`${child.name}ListProps`, from) };
    };
    const lists = related.map((spec) => ({ spec, part: partOf(spec) }));
    const ownLists = lists.flatMap(({ spec, part }) => (part === undefined ? [] : [{ spec, part }]));

    const spec = props().set("entity", str(name)).set("path", str(object.restPath))
      .setAll(jsonNamesMember(w, entity, JSON_NAMES_TYPE));
    const title = entity.group(GROUP_NAME_CHOICE) !== undefined ? choiceEntriesFor(entity, ctx)[0]?.field : undefined;
    if (title !== undefined) spec.set("titleField", str(title));
    if (pages.list) spec.set("listPlace", place("list"));
    if (lists.length > 0) {
      spec.set("related", arr(lists.map(({ spec: r, part }) => {
        const tab = props()
          .set("key", str(r.entryKey))
          .set("title", str(r.title))
          .set("words", arr([`${name}.${r.relationName}.title`, `${r.targetEntity}.${r.targetGroup}.title`].map(str)));
        if (part !== undefined) {
          const hooks = w.use("relatedListHooks", TANSTACK);
          const group = r.targetGroup === GROUP_NAME_LIST ? "" : ` group=${str(r.targetGroup)}`;
          tab.set("content", `(record, tab) => <${part.list}${group} {...${hooks}(${str(r.backRefField!)}, record.${object.pkField}, tab)} />`);
        }
        return tab;
      })));
    }
    w.blank();
    w.doc(`What the model says about the page of one ${name}.`);
    w.line(`export const ${lowerFirst(name)}RecordPage: ${w.useType("RecordPageSpec", REACT)}<${row}> = `, spec, ";");

    const sectionKeys = ownLists.map(({ spec: r }) => str(r.entryKey)).join(" | ");
    w.blank();
    w.block(`export interface ${name}RecordPageProps extends ${slots}<${row}>, Pick<${recordProps}, ${layout.hasViewGroup ? '"draw" | "fields"' : '"draw"'}> {`, () => {
      w.line(`readonly recordKey?: ${recordKey} | undefined;`);
      w.line("/** A record already read; then nothing is requested. */");
      w.line(`readonly record?: ${row} | undefined;`);
      if (layout.hasViewGroup) {
        const own = `NonNullable<${recordProps}["sections"]>`;
        if (ownLists.length > 0) w.line("/** The related lists are not among them: `tabs` and `lists` change those. */");
        w.line(`readonly sections?: ${ownLists.length > 0 ? `Omit<${own}, ${sectionKeys}>` : own} | undefined;`);
      }
      if (ownLists.length > 0) {
        w.block("readonly lists?: {", () => {
          for (const { spec: r, part } of ownLists) {
            const group = r.targetGroup === GROUP_NAME_LIST ? "" : `<${str(r.targetGroup)}>`;
            w.line(`readonly ${key(r.entryKey)}?: Omit<${part.props}${group}, "group"> | undefined;`);
          }
        }, "} | undefined;");
      }
    });
    const passed = layout.hasViewGroup ? ["draw", "fields", "sections"] : ["draw"];
    w.blank();
    w.doc(`The page of one ${name}: title, key facts, actions and related lists. Each has a slot.`);
    w.block(`export function ${name}RecordPage({ ${passed.join(", ")}, ...page }: ${name}RecordPageProps): ${element} {`, () => {
      w.block("return (", () => {
        w.block(`<${recordPage}<${row}> spec={${lowerFirst(name)}RecordPage}${screens !== undefined ? ` screens={${screens}}` : ""}${ui !== undefined ? ` components={${ui}}` : ""} {...page}>`, () => {
          w.line(`{(record) => <${record} record={record} ${passed.map((p) => `${p}={${p}}`).join(" ")} />}`);
        }, `</${recordPage}>`);
      }, ");");
    });
  }

  if (pages.list) {
    const listPage = w.use("ListPage", REACT);
    const joined = w.use("joinListHooks", REACT);
    const list = w.use(`${name}List`, file("columns"));
    const listProps = w.useType(`${name}ListProps`, file("columns"));
    const spec = props().set("entity", str(name)).set("group", str(GROUP_NAME_LIST));
    const title = titleOf("list");
    if (title !== undefined) spec.set("title", str(title));
    if (object.hasItemRoute) spec.set("keyFields", arr([str(object.pkField)]));
    if (pages.record) spec.set("viewPlace", place("record"));
    w.blank();
    w.doc(`What the model says about the page that lists ${name}.`);
    w.line(`export const ${lowerFirst(name)}ListPage: ${w.useType("ListPageSpec", REACT)} = `, spec, ";");
    w.blank();
    w.block(`export interface ${name}ListPageProps extends ${w.useType("ListPageSlots", REACT)} {`, () => {
      w.line("/** Anything the generated list takes: its columns, row actions, table, page size. */");
      w.line(`readonly list?: ${listProps} | undefined;`);
      w.line("/** Conditions of the address, such as those of a link into this list. */");
      w.line("readonly filter?: Readonly<Record<string, unknown>> | undefined;");
      w.line("/** Takes the condition on one field, or all of them, out of the address. */");
      w.line("readonly onRemoveFilter?: ((field?: string) => void) | undefined;");
      if (pages.record) {
        w.line("/** The slots of the record beside the list. `false` opens a row on its own page. */");
        w.line(`readonly record?: Omit<${name}RecordPageProps, "recordKey" | "record"> | false | undefined;`);
      }
    });
    w.blank();
    w.doc(`The page that lists ${name}${pages.record ? ", with the record of a row in a drawer beside it" : ""}.`);
    w.block(`export function ${name}ListPage({ list, filter, onRemoveFilter, ${pages.record ? "record, " : ""}...page }: ${name}ListPageProps): ${element} {`, () => {
      w.block("return (", () => {
        w.open(`<${listPage}<${row}>`);
        w.line(`spec={${lowerFirst(name)}ListPage}`);
        if (screens !== undefined) w.line(`screens={${screens}}`);
        w.line("{...page}");
        if (pages.record) {
          w.line(`record={record === false ? undefined : (key) => <${name}RecordPage {...record} recordKey={key} layout="drawer" />}`);
        }
        w.close(">");
        w.indented(() => {
          w.line(`{(hooks) => <${list} {...${joined}<${row}, ${listProps}>({ linkFilter: filter && { values: filter, onRemove: onRemoveFilter }, ...list }, hooks)} />}`);
        });
        w.line(`</${listPage}>`);
      }, ");");
    });
  }

  for (const kind of ["create", "update"] as const) {
    if (!pages[kind]) continue;
    const formPage = w.use("FormPage", REACT);
    const form = w.use(`${name}Form`, file("form"));
    const formProps = w.useType(`${name}FormProps`, file("form"));
    const recordKey = w.useType("RecordKey", RUNTIME_WEB);
    const component = `${name}${COMPONENT_SUFFIX[kind]}`;
    const spec = props().set("entity", str(name)).set("kind", str(kind));
    if (pages.record) spec.set("viewPlace", place("record"));
    if (pages.list) spec.set("listPlace", place("list"));
    w.blank();
    w.block(`export interface ${component}Props extends ${w.useType("FormPageSlots", REACT)} {`, () => {
      if (kind === "update") w.line(`readonly recordKey?: ${recordKey} | undefined;`);
      w.line("/** What the form starts with, such as the parent of a related list. */");
      w.line("readonly values?: Readonly<Record<string, unknown>> | undefined;");
      w.line(`readonly form?: Partial<${formProps}> | undefined;`);
    });
    w.blank();
    w.doc(kind === "create" ? `The page to add one ${name}.` : `The page to edit one ${name}.`);
    const keyed = kind === "update";
    w.block(`export function ${component}({ ${keyed ? "recordKey, " : ""}values, form, ...page }: ${component}Props): ${element} {`, () => {
      w.line(`const queryClient = ${w.use("useQueryClient", "@tanstack/react-query")}();`);
      w.block("return (", () => {
        w.open(`<${formPage}`);
        w.line("spec={", spec, "}");
        if (screens !== undefined) w.line(`screens={${screens}}`);
        if (keyed) w.line("recordKey={recordKey}");
        w.line("{...page}");
        w.close(">");
        w.indented(() => {
          w.block("{(saved) => (", () => {
            w.open(`<${form}`);
            if (keyed) {
              w.line('mode="update"');
              w.line(`id={${object.pkType === "number" ? "Number" : "String"}(recordKey)}`);
            }
            w.line(`initialValues={values as Partial<${row}> | undefined}`);
            w.line(`submitLabel="${keyed ? "Save" : "Create"}"`);
            w.line("{...form}");
            w.block("onDone={(row) => {", () => {
              w.line("void queryClient.invalidateQueries();");
              w.line("form?.onDone?.(row);");
              w.line(keyed ? "saved(recordKey);" : `saved(row.${object.pkField} as ${recordKey});`);
            }, "}}");
            w.close("/>");
          }, ")}");
        });
        w.line(`</${formPage}>`);
      }, ");");
    });
  }
  return w.toString();
}

/** The places that have a page in this run, in the order of the model. */
function pagePlaces(model: ScreensPlacesModel, pagesOf: PagesFileRenderOpts["pagesOf"]) {
  return model.objects.flatMap((object) => {
    const pages = pagesOf(object);
    return PAGE_KINDS.filter((kind) => pages[kind]).flatMap((kind) => {
      const place = model.places.find((p) => p.name === `${object.qualifier}.${PLACE_KINDS[kind]}`);
      return place === undefined || place.defaultPath === null ? [] : [{ object, kind, place, path: place.defaultPath }];
    });
  });
}

/** Render `screens.table.ts`: the address and title of every generated page. No React in it. */
export function renderScreensTableFile(model: ScreensPlacesModel, pagesOf: PagesFileRenderOpts["pagesOf"]): string {
  const w = new TsWriter();
  w.header(`// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`);
  const places = pagePlaces(model, pagesOf);
  const openOptions = w.useType("WebOpenOptions", RUNTIME_WEB);
  const webOpenType = w.useType("WebOpen", RUNTIME_WEB);
  const webOpen = w.use("webOpen", RUNTIME_WEB);
  w.doc("Every generated page: its default address, the object it shows and its title.");
  w.block("export const SCREEN_ROUTES = {", () => {
    for (const { object, kind, place, path } of places) {
      w.line(`${key(place.name)}: `, props()
        .set("path", str(path)).set("object", str(object.qualifier))
        .set("kind", str(kind)).set("title", str(place.defaultTitle)), ",");
    }
  }, "} as const;");
  w.blank();
  w.line("export type ScreenPlace = keyof typeof SCREEN_ROUTES;");
  w.blank();
  const withCollections = [...new Map(places.map(({ object }) => [object.qualifier, object.singleCollectionSegment]))]
    .flatMap(([qualifier, segment]) => (segment === null || segment === undefined ? [] : [[qualifier, segment] as const]));
  w.block("const COLLECTIONS: Readonly<Record<string, string>> = {", () => {
    for (const [qualifier, segment] of withCollections) w.line(`${key(qualifier)}: ${str(segment)},`);
  }, "};");
  w.blank();
  w.block(`const PATHS: Readonly<Partial<Record<ScreenPlace, string>>> = {`, () => {
    for (const { place, path } of places) if (place.needsExplicitWebOpenPath) w.line(`${key(place.name)}: ${str(path)},`);
  }, "};");
  w.blank();
  w.doc("`open` for the screens file: it knows every generated page, and nothing links to another. `Extra` names the application's own, with their `paths`.");
  w.block(
    `export function openScreens<Extra extends string = never>(options: ${openOptions}<ScreenPlace | Extra> = {}): ${webOpenType}<ScreenPlace | Extra> {`,
    () => {
      w.block(`return ${webOpen}<ScreenPlace | Extra>({`, () => {
        w.line("onlyPlaces: true,");
        w.line("...options,");
        w.line("places: [...(Object.keys(SCREEN_ROUTES) as ScreenPlace[]), ...(options.places ?? [])],");
        w.line("collections: { ...COLLECTIONS, ...options.collections },");
        w.line("paths: { ...PATHS, ...options.paths } as Partial<Record<ScreenPlace | Extra, string>>,");
      }, "});");
    },
  );
  return w.toString();
}

/** Render `screens.pages.tsx`: the page of every place in `screens.table.ts`. */
export function renderScreensPagesFile(
  model: ScreensPlacesModel,
  ctx: RenderContext,
  opts: PagesFileRenderOpts,
): string {
  const w = new TsWriter();
  w.header(`// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`);
  const routes = w.use("ScreenRoutes", REACT);
  const routesProps = w.useType("ScreenRoutesProps", REACT);
  const element = w.useType("ReactElement", "react");
  const component = w.useType("ComponentType", "react");
  const pageProps = w.useType("ScreenRoutePageProps", REACT);
  const place = w.useType("ScreenPlace", withLocalExt("./screens.table", ctx));
  const screens = opts.screens !== undefined
    ? w.use("screens", relativeModuleSpecifier(ctx.outputLayout, undefined, opts.screens, ctx.extStyle), "appScreens")
    : undefined;
  w.doc("The generated page of every place. Spread it and put a page of your own over any of them.");
  w.block(`export const SCREEN_PAGES: Readonly<Record<${place}, ${component}<any>>> = {`, () => {
    for (const { object, kind, place: at } of pagePlaces(model, opts.pagesOf)) {
      const from = barrelEntrySpecifier(ctx.outputLayout, object.pkg, `${object.name}.pages`, ctx.extStyle);
      const page = `${object.name}${COMPONENT_SUFFIX[kind]}`;
      // Two packages may hold an object of the same name.
      const local = object.qualifier === object.name ? page : `${object.qualifier.replace(/\W+/g, "_")}${COMPONENT_SUFFIX[kind]}`;
      w.line(`${key(at.name)}: ${w.use(page, from, local)},`);
    }
  }, "};");
  w.blank();
  w.block(`export interface AppPagesProps extends Omit<${routesProps}, "pages"> {`, () => {
    w.line("/** Pages of the application: over a generated one, or of a place of its own. */");
    w.line(`readonly pages?: Readonly<Partial<Record<${place} | (string & {}), ${component}<${pageProps}>>>> | undefined;`);
  });
  w.blank();
  w.doc("Draws the page the address names.");
  w.block(`export function AppPages({ pages, ...rest }: AppPagesProps): ${element} {`, () => {
    w.line(`return <${routes}${screens !== undefined ? ` screens={${screens}}` : ""} {...rest} pages={{ ...SCREEN_PAGES, ...pages }} />;`);
  });
  return w.toString();
}

const withLocalExt = (module: string, ctx: RenderContext): string =>
  relativeModuleSpecifier("flat", undefined, module, ctx.extStyle);
