- **TypeScript client tier: `recordAdmin()` replaced by the frame and places (`screensRoutes()`); target guide and test kit added.**
  `recordAdmin()` (never released in 1.3.x) has been removed in favor of the model-driven frame
  and places (`screensRoutes()`). If you wired `recordAdmin()` from a 1.4.0 candidate, replace
  it with a two-line frame in your model, `screensRoutes()`, and `<ScreensApp>`:

  **Before** (`metaobjects.config.ts` and app mount):

  ```ts
  // metaobjects.config.ts
  generators: [entityFile(), formFile(), tanstackQuery(), tanstackGrid(), tanstackGridHook(), recordAdmin()]
  ```

  ```tsx
  import { SubscriberAdmin } from "./generated/Subscriber.admin";

  <EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
    <SubscriberAdmin title="Subscribers" />
  </EntityFetcherProvider>
  ```

  **After** (two lines in metadata, `screensRoutes()` in `metaobjects.config.ts`, and `<ScreensApp>`):

  ```yaml
  # metaobjects/meta.app.yaml
  - system.software:
      name: App
      children:
        - app.client: { name: web, shell: admin }
  - place: { name: admin, title: Admin, opens: [Subscriber.list] }
  ```

  ```ts
  // metaobjects.config.ts
  generators: [entityFile(), formFile(), tanstackQuery(), tanstackGrid(), tanstackGridHook(), screensRoutes()]
  ```

  ```tsx
  import { defineScreens, webOpen } from "@metaobjectsdev/runtime-web";
  import { ScreensApp } from "./generated/screens.routes";

  const screens = defineScreens({
    fetcher,
    baseUrl: "/api",
    open: webOpen({ create: "panel", update: "panel" }),
    words: { "Subscriber.list.title": "Subscribers" },
  });

  <EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
    <ScreensApp screens={screens} title="Admin" />
  </EntityFetcherProvider>
  ```

  Note that clicking a row in `<ScreensApp>` opens `Subscriber.view` (the record screen) before
  `Subscriber.update`, and to embed without changing `window.location` pass
  `address: memoryAddress("/subscribers")` to `webOpen(...)`.

  To build a screens target in another UI framework or test an existing one against all five
  target points, see `docs/features/screens-target-guide.md` and
  `@metaobjectsdev/runtime-web/target-test-kit`.
