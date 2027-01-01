# Lists and pages

A working list page, record page, side drawer and related-list tabs, from a model and about 65
lines of application. The generator writes the rest.

| File | What it is |
|---|---|
| `metaobjects/meta.learn.json` | the model: courses, their lessons, teachers and tags |
| `metaobjects.config.ts` | `webScreens({ views: [...] })`, the one setting that turns the screens on |
| `src/screens.tsx` | what the application decides: its fetch call, its look, its words |
| `src/app.tsx` | mounts the pages |
| `src/app.css` | the colours and spacing |
| `src/generated/` | written by `meta gen` |
| `backend/` | a stand-in for an API that already exists: it pages by cursor and names its parameters its own way |

Run it from the repository root. The last command prints the address:

```bash
bun install && bun run build
cd examples/lists-and-pages
bun run dev
```

Things to try: open a row (the address becomes `/courses?open=2`), press Back, step to the next
record in the drawer, open the whole page and change tabs (`/courses/2?tab=tags`), narrow the
window to a phone, and open `/courses?filter[status]=draft`.

`test/browser.test.ts` does the same in a real browser, and fails when the application grows past
100 lines. It needs Chrome.

There are no forms here (`forms: false`), so no page offers New or Edit. Leave that setting out and
the add and edit pages come too.

The guide is [`docs/features/screens-pages.md`](../../docs/features/screens-pages.md).
