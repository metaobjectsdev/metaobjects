# Lists and pages

A list, a record and a form are generated. The page around them is too: the title, the row that
opens in a drawer beside the list, the related lists as tabs, the way back, and the address of each.
An application supplies its look, its route names and its fetch call.

React only. [What Angular has](#angular) is at the end. The worked example is
[`examples/lists-and-pages`](../../examples/lists-and-pages/): four entities, a list page, record
page, drawer and tabs, from about 65 lines of application.

Nothing here is modelled in metadata. The pages are parts you can use alone, and `webScreens()`
writes one small file per entity that joins them. A project that turns none of it on generates what
it generated before.

## Turn it on

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { webScreens } from "@metaobjectsdev/codegen-ts-tanstack";

export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",
  generators: [entityFile(), ...webScreens({ views: ["Course", "Lesson"], screens: "../screens" })],
});
```

`webScreens()` is `tanstackGrid()`, `tanstackGridHook()`, `tanstackQuery()`, `recordFile()`,
`formFile()` and `screensPages()` with one filter, target and look. Each still stands on its own.

| Option | What it does |
|---|---|
| `views` | the objects that get screens, by name (`"learn::Course"` where two packages share a name) or by a test. All of them when left out. A name the model does not have is an error |
| `target` | the output target of all of them |
| `screens` | the module of your screens file, from the output root |
| `componentMap` | the module of your [component map](ui-catalog.md) |
| `forms: false` | no forms, so no pages to add or edit either |
| `pages: false` | lists, records and forms without the pages |

`screensPages()` (`screens-pages`) writes:

| File | What is in it |
|---|---|
| `<Entity>.pages.tsx` | `<Entity>ListPage`, `<Entity>RecordPage`, and `<Entity>CreatePage` and `<Entity>UpdatePage` when the run writes forms |
| `screens.table.ts` | `SCREEN_ROUTES` with each page's address, the `ScreenPlace` type, and `openScreens()` |
| `screens.pages.tsx` | `<AppPages>`, which draws the page the address names |

A page exists when the same run writes its part to the same target, and the model declares view
groups. An entity whose key has several parts gets a list page and no page of one record, because it
has no route for one record.

Use [`screensRoutes()`](screens-shared-file.md#generating-places-menus-canopen-and-routes-screens-routes)
instead when the model declares its own places and a frame with a menu.

## Your screens file

```tsx
// src/screens.tsx
import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import { openScreens, type ScreenPlace } from "./generated/screens.table";

const call: EntityFetcher = async (path, init) => {
  const answer = await fetch(`/api${path}`, init);
  if (!answer.ok) throw Object.assign(new Error(answer.statusText), { status: answer.status });
  return answer.status === 204 ? undefined : answer.json();
};

export const screens = defineScreens<{ places: ScreenPlace }>({
  fetcher: call,
  open: openScreens({ record: "panel" }),
  grid: { paging: "cursor", total: true, table: { chips: true } },
  page: { attrs: { title: { className: "page-title" } } },
});
```

```tsx
// src/app.tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ScreensProvider } from "@metaobjectsdev/react";
import { AppPages } from "./generated/screens.pages";
import { screens } from "./screens";

const client = new QueryClient();

export const App = () => (
  <QueryClientProvider client={client}>
    <ScreensProvider screens={screens}>
      <AppPages otherwise={<p>There is no such page.</p>} />
    </ScreensProvider>
  </QueryClientProvider>
);
```

`openScreens()` is [`webOpen()`](screens-shared-file.md) that knows the generated pages. It takes the
same options. Name pages of your own with `places` and `paths`:
`openScreens<"today">({ places: ["today"], paths: { today: "/" } })`. It sets `onlyPlaces`, so a
list offers no New, a row no link and a record no Edit when there is no such page. `webOpen()` alone
does not, unless you pass `onlyPlaces: true`.

### An API with its own routes

`routeFetcher()` hands your code a list request in parts, so you need not read the query string.

```ts
import { routeFetcher } from "@metaobjectsdev/runtime-web";

const fetcher = routeFetcher({
  routes: {
    "/courses": {
      list: async ({ filters, search, sort, limit, after }) => {
        const page = await call("/find-courses", { filters, search, sort, limit, after });
        return { rows: page.items, total: page.count, next: page.next };
      },
      record: (key) => call(`/course/${key}`),
      related: (key, name, request) => call(`/course/${key}/${name}`, request),
      write: ({ method, rest, body }) => call(`/course/${rest.join("/")}`, { method, body }),
    },
  },
});
```

`flatListParams(request, { names, maxLimit })` turns the parts into plain parameters for an API with
one parameter per condition. A request or a condition that no route takes is refused with an error.
It is never dropped, because the list would then show rows the person had filtered out.

## The list

**The total and the range.** A list that pages by cursor says "1–50 of 65" and reads once a page.
It uses the total in the server's answer. `grid: { total: true }` asks for it in the same request
(`withCount=1`); leave it out when your server always sends one. Without a total the list has no "of".

**The address.** `grid: { state: addressState() }` keeps the search, order, filters and position in
the address, and the list follows Back and Forward. With `names` the address is short, and what a
list starts with is left out of it.

```ts
addressState({
  mode: "push",                                   // a step of Back per change; "replace" by default
  names: { search: "q", sort: "s", after: "from", filters: { teacherId: "teacher" } },
  sortStyle: "underscore",                        // ?s=title_desc&teacher=4
});
```

For an application served from one file, give `hashAddress()` to both, and every address stands
after the `#`: `openScreens({ address })` and `addressState({ address })`.

**Conditions from a link.** `/courses?filter[status]=draft` opens the list with that condition.
With `table: { chips: true }` it is drawn as a chip that takes it off again. A list you mount
yourself does this with `linkFilter={{ values, onRemove }}`.

**The table's look.** `grid.table` applies to every list, and the `table` prop to one.

| Setting | What it does |
|---|---|
| `attrs` | class names, styles and `data-*` by part (`table`, `row`, `cell`, `pager`, `pagerPrevious`, `pagerNext`, `card`, …), or a function of the row and column |
| `cards` | cards in place of the table under `cardsBelow` pixels (600); a list names the columns on a card |
| `chips` | the active search and filters as words, each with a way to take it off |
| `pager: "simple"` | the range with Previous and Next |
| `columnMenu: false`, `columnFilters: false` | leave those controls out |
| `compact` | the small table inside a record |
| `labels` | the words the table says itself |

To write the markup yourself, call `useGridTable()` with the props `<EntityGrid>` takes. It returns
the headings, rows, cells, chips and range.

## The pages

Each page has slots. `<AppPages>` takes pages of your own over the generated ones:

```tsx
const CoursePage = (props: CourseRecordPageProps) => (
  <CourseRecordPage
    {...props}
    facts={["status", "teacherId"]}
    description={(course) => course.summary}
    leadActions={["publish"]}
    tabs={{ tags: false, notes: { title: "Notes", content: (course) => <Notes of={course.id} /> } }}
    lists={{ lessons: { pageSize: 5 } }}
  />
);

<AppPages pages={{ "Course.view": CoursePage }} />
```

| Slot | Page | What it is |
|---|---|---|
| `title`, `description`, `look` | all | the page's title, a text under it, its class names and words |
| `actions` | list | buttons beside the title |
| `actions` | record | a function of the record and the declared actions, in place of them |
| `extras` | list, record | between the title and the list, or between the fields and the tabs |
| `list` | list | anything the generated list takes: columns, row actions, page size |
| `record` | list | the slots of the record in the drawer; `false` opens a row on its own page |
| `facts` | record | entries of the `view` group that stand first, or facts of your own |
| `leadActions` | record | the actions beside the title; the others go under "More actions" |
| `omit` | record | entries the page leaves out |
| `tabs`, `lists` | record | change, add or remove a tab; settings of each related list |
| `related` | record | `"tabs"`, `"stacked"` or `"none"` |
| `back` | record, form | the way back |

On a page the related lists are tabs, and the open one is in the address (`?tab=tags`). In a drawer
they stand under each other. A related list leaves out the column that names its parent.

The drawer opens beside the list from `page.drawerFrom` pixels (700), and its record is in the
address (`/courses?open=2`), so Back closes it and a link opens it. It steps to the next and previous
row, Escape closes it, and the focus returns to the row. On a narrower window a row goes to the
record's own page.

### The look

`page: { attrs, labels, drawerFrom, actionsShown }` in the screens file applies to every page, and
`look` to one.

**A part with a class name or a style of its own gets none of the built-in style.** A class on
`header` must also lay out the title and its actions, and one on `drawer` must also place the drawer.

The built-in styles use the system colours, so a page follows light and dark when your application
sets `color-scheme`.

A `draw` entry is keyed by view, not by field type. An enum is drawn by its `dropdown` view, so
`draw: { dropdown: ... }` draws its value.

### Parts without the generator

`ListPage`, `RecordPage`, `RecordDrawer`, `FormPage`, `ScreenRoutes` and `useOpenRecord` come from
`@metaobjectsdev/react`, and `relatedListHooks` from `@metaobjectsdev/tanstack`. A generated page is
these parts with a `spec`. `meta eject screens-pages` copies the generator into your repository.

## Angular

`@metaobjectsdev/angular` is source-only. Its list has the cursor total (`withTotal`) and range, and
follows the address. `onlyPlaces` holds in its lists and records. It has no list page, record page,
drawer, tabs, cards or chips, and `webScreens()` writes React only.

## See also

- [`screens-shared-file.md`](screens-shared-file.md): the screens file, view groups, lists, actions
- [`ui-catalog.md`](ui-catalog.md): the component map
- [`api-contract.md`](api-contract.md): what a list request looks like on the wire
