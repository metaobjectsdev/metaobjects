# Image upload

`view.image` is a presentation control for a `field.string` that stores an
**opaque storage key**, not image bytes. The generated form renders a
metadata-driven upload + crop control (`<ImageUpload>`) that hands the picked
image to a consumer-supplied adapter and stores only the key the adapter
returns. No image bytes ever cross the MetaObjects wire — the field, the
generated Zod schema, and the REST payload all carry a plain string.

This is a **TS-web-only** feature — the upload widget, crop UI and adapter
contract exist only in the TypeScript web client, and no other port ships one.
`view.image` and its five attrs (`@aspectRatio` … `@maxBytes`) are cross-port
vocabulary that is language-specific to TypeScript, whose client tier serves every backend
(`ports: ["typescript"]` in the registry manifest —
`fixtures/registry-conformance/README.md`). Every port registers the attrs and
loads them strictly, and none but TypeScript acts on them. A backend port reads
the field as the plain string it is.

## Authoring: `field.string` + `view.image`

Attach a `view.image` child to a `field.string` field. All five attrs are
optional.

```jsonc
{ "field.string": {
    "name": "coverKey",
    "@maxLength": 80,
    "children": [
      { "view.image": {
          "@aspectRatio": 1.777,
          "@maxEdge": 2000,
          "@store": "photos",
          "@accept": ["image/jpeg", "image/png"],
          "@maxBytes": 10485760
      }}
    ]
}}
```

Sigil-free YAML (see [yaml-authoring.md](yaml-authoring.md)):

```yaml
field.string: coverKey
maxLength: 80
children:
  - view.image:
      aspectRatio: 1.777
      maxEdge: 2000
      store: photos
      accept: [image/jpeg, image/png]
      maxBytes: 10485760
```

| Attr | Type | Purpose |
|---|---|---|
| `@aspectRatio` | double | Crop aspect ratio (width / height). Omit for a freeform crop. |
| `@maxEdge` | int | Longest-edge bound in px for the re-encoded output. |
| `@store` | string | Opaque storage-namespace hint passed to the upload adapter. This is a hint the adapter interprets — it is **not** infrastructure configuration, and MetaObjects never talks to a storage backend directly. |
| `@accept` | string[] | Accepted MIME types. This is a client-side guard only — the server must re-enforce it. |
| `@maxBytes` | int | Client-side size ceiling in bytes. Also a guard only — the server must re-enforce it. |

## What the generated form renders

The generated `<Entity>Form` dispatches a `view.image` field to `<ImageUpload>`
wrapped in react-hook-form's `<Controller>` (a bound native `<input>` can't
drive a file-upload control's value/onChange contract). The `Controller` and
`ImageUpload` imports are emitted only when the entity has an image field.

```tsx
<Controller
  name="coverKey"
  control={form.control}
  render={({ field }) => (
    <ImageUpload
      value={field.value as string | null}
      onChange={field.onChange}
      meta={{
        aspectRatio: 1.777,
        maxEdge: 2000,
        store: "photos",
        accept: ["image/jpeg", "image/png"],
        maxBytes: 10485760,
      }}
    />
  )}
/>
```

`<ImageUpload>` renders the current image (via the adapter's `imageUrl`) plus
Upload/Replace/Remove actions. Picking a file opens a lazy-loaded crop UI
(`react-easy-crop`); saving the crop re-encodes the selection to a bounded
JPEG on a `<canvas>` (which strips EXIF as a side effect — see
[Expected backend contract](#expected-backend-contract)) and hands the blob to
the adapter. Only the resulting key is written back through `onChange`.
`<ImageUpload>` is also usable standalone, outside a generated form.

## Runtime wiring: the `ImageUploadAdapter` contract

`<ImageUpload>` has no knowledge of the storage backend, upload endpoint, or
auth — it reads an adapter from React context. Wrap your app (or the relevant
subtree) in `<ImageUploadAdapterProvider>`:

```tsx
import { ImageUploadAdapterProvider } from "@metaobjectsdev/react";
import type { ImageUploadAdapter } from "@metaobjectsdev/runtime-web";

const imageAdapter: ImageUploadAdapter = {
  async upload(blob, { store }) {
    const body = new FormData();
    body.set("file", blob, "image.jpg");
    if (store) body.set("store", store);
    const res = await fetch("/api/images", { method: "POST", body });
    if (!res.ok) throw new Error(`upload failed: ${res.status}`);
    return (await res.json()) as { key: string };
  },
  imageUrl(key) {
    return `/api/images/${key}`;
  },
};

export function App() {
  return (
    <ImageUploadAdapterProvider value={imageAdapter}>
      {/* ... your routes / generated forms ... */}
    </ImageUploadAdapterProvider>
  );
}
```

The contract, exported as a type from `@metaobjectsdev/runtime-web`:

```ts
interface ImageUploadAdapter {
  upload(blob: Blob, opts: { store?: string }): Promise<{ key: string }>;
  imageUrl(key: string): string;
}
```

The library ships **no concrete adapter** — `upload`/`imageUrl` are the seam a
consumer implements against its own backend. `useImageUploadAdapter()` reads
the adapter from context and throws a descriptive error if called outside a
`<ImageUploadAdapterProvider>`.

## Expected backend contract

The adapter is a thin client for a backend you own. That backend is expected
to expose:

1. **`POST` (multipart) → `{ key }`** — accepts the uploaded blob, stores it
   under an object key (optionally namespaced by the `store` hint), and
   returns that opaque key. The generated field stores exactly this string.
2. **`GET <key>` → bytes** with an immutable cache header (e.g.
   `Cache-Control: public, max-age=31536000, immutable`) — a stored image's
   bytes never change in place; a replace produces a new key, so the old key's
   response can be cached forever.
3. **A server-side EXIF re-check.** The client-side crop/upload path
   (`cropToBlob` / `reencodeJpeg` in `@metaobjectsdev/runtime-web`) re-encodes
   the selection through a `<canvas>`, which strips EXIF (orientation, GPS,
   camera metadata) as a side effect of the redraw. That is a client
   convenience, not a security boundary — a malicious or nonstandard client
   can send anything. The backend must independently strip or re-check EXIF
   (and re-validate MIME type / size) on every upload; never trust the client
   re-encode.

MetaObjects does not generate or ship this backend — it is documented so an
adapter can be implemented against any storage/serving stack.

## CSP requirement: `img-src` must allow `blob:`

`<ImageUpload>`'s local preview and the crop UI (`react-easy-crop`) render the
picked file as a `blob:` object URL (`URL.createObjectURL`) before anything is
uploaded. If your app sets a Content-Security-Policy, its `img-src` directive
must include `blob:` or the local preview/crop will be blocked:

```
Content-Security-Policy: img-src 'self' blob: https://your-image-host;
```

## Styling: opt-in `form.css`

Default styling for the generated form controls and `<ImageUpload>` ships as
an optional CSS file:

```ts
import "@metaobjectsdev/react/form.css";
```

It targets stable class names (`metaobjects-form`, `metaobjects-field-*`,
`metaobjects-image-*`, `metaobjects-form-submit`, …) at single-class
specificity so a host app's reset styles win, and resolves colors through
`--mo-*` CSS custom properties with fallback hex values — themable with zero
configuration, override any subset.

`<ImageUpload>` and `cropToBlob` live on their own subpath,
**`@metaobjectsdev/react/image-upload`**, and the crop library, `react-easy-crop`, is an
**optional peer** of `@metaobjectsdev/react` (`>=6.2.3 <7.0.0`). A project with a `view.image`
field installs it beside the package:

```bash
npm install react-easy-crop
```

```tsx
import { ImageUpload } from "@metaobjectsdev/react/image-upload";
import { ImageUploadAdapterProvider } from "@metaobjectsdev/react";
```

The generated form imports `ImageUpload` from the subpath, and only when the entity has an image
field, so a project without one installs nothing extra and its bundle never reaches the crop
code. The adapter provider stays on the package root, because it imports nothing optional and an
app wires it once for the whole tree. Inside `<ImageUpload>` the crop UI is still loaded with
`React.lazy`, so it lands in its own chunk.

> **Why a subpath, and not the root.** Through `0.21.4` `react-easy-crop` was an optional peer while
> `ImageUpload` was exported from the package root, so `image-upload.js` sat in every consumer's
> module graph. Bundlers resolve the whole graph before tree-shaking, and a dynamic `import()` of a
> missing package is fatal to **webpack, Next.js (Turbopack and webpack), esbuild and Bun** alike
> (only Vite special-cases optional peers). So every consumer of the generated forms failed to
> build, whether or not they authored an image field. From `0.21.5` to 1.2 it was a regular
> dependency instead, installed for everyone. Since 1.3.0 nothing reachable from the root imports
> it, which `test/browser-bundleable.test.ts` holds every optional peer to: the root must still
> bundle with the optional peer absent.
>
> **Upgrading from 1.2.** Regenerate (`meta gen`): a form with an image field changes its
> `ImageUpload` import to the subpath. Code that imports `ImageUpload` or `cropToBlob` from
> `@metaobjectsdev/react` by hand moves to `@metaobjectsdev/react/image-upload`. If the project has
> an image field, add `react-easy-crop` to its dependencies; it is no longer installed for you.

## Storage & wire contract

- The field is a plain `field.string` (e.g. `@maxLength 80`); only the opaque
  key is stored in the column and travels on the wire — request bodies,
  response bodies, and the generated Zod schema all see a string, exactly
  like any other string field.
- Image **bytes** flow app → adapter → backend only, over the separate
  multipart/GET endpoints described above. They never pass through a
  MetaObjects-generated route, schema, or the entity's own REST payload.
- Replacing an image is a new upload producing a new key; nothing is mutated
  in place.
- Because the stored value is an ordinary string, no other port needs image
  logic to interoperate with this field — a Java/Kotlin/C#/Python service
  reading or writing the same entity just sees a string column.

## See also

- [field-types.md](field-types.md) — `field.string` and the common field
  attribute reference
- [../ports/typescript-client.md](../ports/typescript-client.md) — the
  broader React/TanStack client surface (`useEntityForm`, `<CurrencyInput>`,
  generated hooks/grids) that `<ImageUpload>` slots into
- [yaml-authoring.md](yaml-authoring.md) — sigil-free YAML authoring front-end
