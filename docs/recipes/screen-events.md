# Recipe: screen events and browser tests

The model declares screen places (`place.page`) and moves (`@opens`), `screensRoutes()`
generates the menu, `canOpen` checks and routes, and `screenMapFile()` / `docsSiteFile()`
draw the whole screen map. Use this guide for the seven-step order of events and browser
checks whenever screens coordinate live updates, multi-step flows, or hand-written pages
around generated lists (`<EntityList>` / `<EntityGrid>`), forms (`<EntityForm>`), records
(`<EntityRecord>`), and routes (`<ScreensApp>`).

## The order of events

Follow these seven steps in order. Nothing in these steps runs on a timer.

1. **Something happens.** A person clicks a button or submits a form, opens a URL, a live
   connection gets a change or reconnects, or a hand-written child asks the parent screen
   to read again.
2. **An action runs once.** Check whether the action is allowed, read its inputs, and send
   the request. Clicking the same button again while the request runs does nothing.
3. **Old answers are dropped.** Use an action's answer only if its screen is still open with
   the same URL parameters. If the person already left, skip the move and show the result as
   a notice. For a data read, use only the newest response.
4. **A matching result updates state and moves.** Apply the result and run its move. A
   person's own move may run ahead of the server record (for example, opening the active
   screen before the status updates), as long as the destination screen may open.
5. **Queries read again only when needed.** Read active queries again after a write request,
   a live message, when a live connection opens (the first time and on reconnect), or when a
   child asks to refresh. Reading on the first open catches any change that landed between
   the initial read and the live connection opening. Read a query only while an open screen,
   rule, or component uses it. Open a live connection only on the innermost screen that needs
   it, not on a shared wrapper. A hand-written child does not pass record facts up in a
   callback. It asks the parent to read again, so a reload sees the same fact.
6. **Rules pick the open screen, outermost first.** A screen's rule says only when it **may**
   be open. Write only what forbids it. Put the rule that moves waiting people on the screen
   they wait on. Keep the child named in the URL if its rule holds; otherwise open the first
   allowed child in written order. While a rule's data is loading, do not move; show a
   loading state. When a needed read returns not found (`404`) or forbidden (`403`), show a
   gone or refused state in place of that screen and its children. Do not close a screen
   while its own action request is still running; wait until step 4 finishes.
7. **The URL updates.** A move the person started adds a Back step, unless it replaces the
   current history entry (as with Start or sign-in). A move caused by a rule turning false
   always replaces the current history entry. Closing a dialog goes back.

## Four browser tests

Run these four checks in a real browser against your hand-written flows.

### 1. Others follow a change untouched

- **Do:** Open the waiting screen in two tabs (Person A and Person B). Have Person A trigger
  the change. Do not touch Person B's tab.
- **Expect:** Person B moves to the next screen on their own, and their URL updates.
- **Common mistake:** Only the click handler navigates, or the waiting screen has no live
  listener that re-fetches the parent query when the record changes.

### 2. Pages replace each other

- **Do:** Open a flow with child screens (such as waiting and active). Move from the first
  child to the second, once by a click and once by a remote change.
- **Expect:** Only the active child renders. The old child unmounts and closes its live
  connection.
- **Common mistake:** Hiding the old screen with CSS instead of unmounting it, or opening
  the live connection on the outer wrapper so two connections stay open at once.

### 3. A missed message still lands right

- **Do:** Open the waiting screen in Person B's tab. Drop Person B's live connection (or
  take the tab offline). Have Person A move the record forward. Restore Person B's
  connection.
- **Expect:** Reconnecting triggers a fresh read, and Person B lands on the current screen
  without reloading the tab.
- **Common mistake:** Changing screens only when a push message arrives, without re-fetching
  queries on reconnect or on the live connection's first open (which loses a change that
  landed between the first read and the connection opening).

### 4. Back and reload work before and after a move

- **Do:** Enter the waiting screen from a list screen. Reload the tab. Trigger the move (such
  as Start). Reload again, then press Browser Back.
- **Expect:** Both reloads keep the right screen open. Pressing Back after a replacing move
  returns to the list screen, never back to the waiting screen.
- **Common mistake:** Pushing a new history entry on Start instead of replacing it, storing
  screen state only in memory instead of the URL and record, or forbidding the destination
  screen while the record is still updating.

## Worked example: waiting room (React Router and TanStack Query)

A host opens a room from `/rooms`, waits at `/rooms/:code/waiting`, and clicks **Start** to
move to `/rooms/:code/session` (or lands on `/rooms/:code/removed` if removed).

### Function that picks the open page

`mayOpen` states only what forbids each screen. Because `session` checks only `!room.removed`,
the host can arrive there right after clicking Start, even while `room.status` is still
`"waiting"`. When `room.status` turns `"active"`, `waiting` is forbidden and other viewers
fall through to `session`.

```ts
// src/room-pages.ts
export type RoomPage = "removed" | "waiting" | "session";

export interface Room {
  code: string;
  status: "waiting" | "active";
  removed: boolean;
}

const PAGE_ORDER: readonly RoomPage[] = ["removed", "waiting", "session"];

function mayOpen(room: Room, page: RoomPage): boolean {
  switch (page) {
    case "removed":
      return room.removed;
    case "waiting":
      return !room.removed && room.status === "waiting";
    case "session":
      return !room.removed;
  }
}

export function pickRoomPage(room: Room, requested?: RoomPage): RoomPage {
  if (requested && mayOpen(room, requested)) return requested;
  return PAGE_ORDER.find((p) => mayOpen(room, p)) ?? "removed";
}
```

### Move that leaves no Back step

`RoomShell` owns the plain read, loading, gone/refused states, and rule-based redirects.
`WaitingRoom` owns the live connection and the Start action, which moves with
`{ replace: true }`. A hand-written child on `session` that learns the viewer was removed
calls `queryClient.invalidateQueries({ queryKey: ["room", code] })` instead of passing the
fact up through a callback.

```tsx
// src/RoomFlow.tsx
import { useEffect, useRef } from "react";
import { Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { pickRoomPage, type Room, type RoomPage } from "./room-pages";

export function RoomShell() {
  const { code = "" } = useParams();
  const segment = useLocation().pathname.split("/").pop() as RoomPage | undefined;
  const query = useQuery<Room, { status: number }>({
    queryKey: ["room", code],
    queryFn: async () => {
      const res = await fetch(`/api/rooms/${code}`);
      if (!res.ok) throw { status: res.status };
      return res.json();
    },
    retry: false,
  });

  if (query.isPending) return <p>Loading room…</p>;
  if (query.error?.status === 404) return <p>This room is gone.</p>;
  if (query.error?.status === 403) return <p>You cannot enter this room.</p>;
  if (!query.data) return <p>Could not load room.</p>;

  const open = pickRoomPage(query.data, segment);
  if (open !== segment) return <Navigate to={`/rooms/${code}/${open}`} replace />;
  return <Outlet />;
}

export function WaitingRoom() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const openCode = useRef(code);

  useEffect(() => {
    openCode.current = code;
    return () => {
      openCode.current = "";
    };
  }, [code]);

  useEffect(() => {
    const events = new EventSource(`/api/rooms/${code}/events`);
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["room", code] });
    events.addEventListener("change", refresh);
    events.onopen = refresh;
    return () => events.close();
  }, [code, queryClient]);

  const start = useMutation({
    mutationFn: async (roomCode: string) => {
      const res = await fetch(`/api/rooms/${roomCode}/start`, { method: "POST" });
      if (!res.ok) throw new Error("Could not start");
      return roomCode;
    },
    onSuccess: (roomCode) => {
      queryClient.invalidateQueries({ queryKey: ["room", roomCode] });
      if (openCode.current === roomCode) {
        navigate(`/rooms/${roomCode}/session`, { replace: true });
      }
    },
  });

  return (
    <section>
      <h1>Waiting room</h1>
      <button disabled={start.isPending} onClick={() => start.mutate(code)}>
        Start
      </button>
    </section>
  );
}
```

### Playwright test (Back and reload)

This test checks rule 4. Remove `{ replace: true }` from `navigate` above and it fails on
the final line: pressing Back leaves the browser stuck in the room instead of returning to
`/rooms`.

```ts
// tests/room-flow.spec.ts
import { expect, test } from "@playwright/test";

test("Back and reload work before and after Start", async ({ page }) => {
  await page.goto("/rooms");
  await page.getByRole("link", { name: "Room alpha" }).click();
  await expect(page).toHaveURL(/\/rooms\/alpha\/waiting$/);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Waiting room" })).toBeVisible();

  await page.getByRole("button", { name: "Start" }).click();
  await expect(page).toHaveURL(/\/rooms\/alpha\/session$/);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Session" })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/rooms$/);
});
```

## Other frameworks

- **Angular:** use route-scoped subscriptions and an `effect()` that calls
  `router.navigate(..., { replaceUrl: true })` when a rule changes.
- **Blazor:** render the chosen child with `@if`, move with `NavigateTo(..., replace: true)`,
  and dispose each SignalR connection with its child component.
- **Server-rendered (Thymeleaf, Razor Pages):** redirect on each request for rules and gone
  records, and use htmx (`hx-replace-url` and server-sent events) if a waiting screen must
  follow changes without a reload.

## See also

- [`docs/features/screens-shared-file.md`](../features/screens-shared-file.md) — shared screen
  file (`defineScreens`), `screensRoutes()`, `screenMapFile()`, the docs-site Screens page,
  and `meta verify` place advisories
- [`docs/features/screens-target-guide.md`](../features/screens-target-guide.md) —
  implementing the five screen target points in another framework and running the target test kit
- [`docs/features/ui-catalog.md`](../features/ui-catalog.md) — UI catalog (v0 and v1) and
  component maps
- [`docs/ports/typescript-client.md`](../ports/typescript-client.md) — generated React forms,
  TanStack Query hooks, and grids
