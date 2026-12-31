- **Web client: whole list and record pages, with a drawer, tabs and addresses, from one setting.**
  An application supplies its look, its route names and its fetch call. The new
  `examples/lists-and-pages` has a list page, record page, drawer, tabs and actions from about 65
  lines of application. Guide: `docs/features/screens-pages.md`. All of it is opt-in, and no model
  word is new.
  - **Codegen.** `webScreens({ views: [...] })` in `@metaobjectsdev/codegen-ts-tanstack` is the grid,
    hooks, record, form and page generators with one filter, target and look. The new `screens-pages`
    generator (`screensPages()`) writes `<Entity>.pages.tsx`, `screens.table.ts` and
    `screens.pages.tsx`; `meta eject screens-pages` copies it.
  - **Pages.** `@metaobjectsdev/react` has `ListPage`, `RecordPage`, `RecordDrawer`, `FormPage`,
    `ScreenRoutes` and `useOpenRecord`. `defineScreens({ page })` sets class names, test ids and
    words for all of them. They work with the keyboard, a screen reader and a narrow window.
  - **Paging.** A list that pages by cursor keeps the total the server sends and says "1–50 of 65"
    with one read a page. `grid.total` asks for the total in the same request.
  - **Address.** `hashAddress()` keeps the page address after the `#`. `addressState()` takes short
    names, and a list now follows Back and Forward. `webOpen({ onlyPlaces: true })` offers no link to
    a page the application does not have.
  - **Fetching.** `routeFetcher()` and `flatListParams()` hand an application with its own API a list
    request in parts, and refuse a condition no route takes instead of dropping it.
  - **Table.** `grid.table` and the `table` prop take class names by part, cards on a narrow window,
    filter chips and a simple pager. `useGridTable()` gives the same without the markup.
    `relatedListHooks()` sets a generated list up under its parent record.
  - **Angular (source-only).** `ListController` keeps a cursor list's total and range (`withTotal`),
    follows the address, and respects `onlyPlaces`. The pages are React only.
