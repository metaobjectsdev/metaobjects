// What the application decides: its look, its route names and its fetch call.
import { defineScreens, routeFetcher, type ListRequest, type ListRouteAnswer } from "@metaobjectsdev/runtime-web";
import { openScreens, type ScreenPlace } from "./generated/screens.table";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const answer = await fetch(`/backend${path}`, init);
  if (!answer.ok) throw Object.assign(new Error(await answer.text()), { status: answer.status });
  return (await answer.json()) as T;
}

/** This API pages by cursor, names its parameters its own way and answers `items`. */
async function search(route: string, request: ListRequest): Promise<ListRouteAnswer> {
  const query = new URLSearchParams({ size: String(request.limit ?? 50) });
  for (const f of request.filters) query.append(f.field, f.value);
  if (request.search) query.set("words", request.search);
  if (request.sort[0]) query.set("order", `${request.sort[0].field} ${request.sort[0].order}`);
  if (request.after) query.set("from", request.after);
  const page = await call<{ items: object[]; count: number; next: string | null }>(`${route}?${query}`);
  return { rows: page.items, total: page.count, next: page.next };
}

export const screens = defineScreens<{ places: ScreenPlace }>({
  fetcher: routeFetcher({
    routes: {
      "/courses": {
        list: (request) => search("/find-courses", request),
        record: (id) => call(`/course/${id}`),
        related: (id, name, request) => search(`/course/${id}/${name}`, request),
        write: ({ method, rest }) => call(`/course/${rest.join("/")}`, { method }),
      },
      "/lessons": { list: (request) => search("/find-lessons", request) },
      "/teachers": {
        list: (request) => search("/find-teachers", request),
        record: (id) => call(`/teacher/${id}`),
      },
      "/tags": { list: (request) => search("/find-tags", request) },
    },
  }),
  open: openScreens({ record: "panel" }),
  draw: { dropdown: (value) => <span className={`badge ${value}`}>{String(value)}</span> },
  grid: { paging: "cursor", table: { cards: true, chips: true, attrs: { card: { className: "card" } } } },
  page: { attrs: { title: { className: "title" } } },
  words: { "Course.list.title": "Our courses" },
});
