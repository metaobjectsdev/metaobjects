# Changelog: delivery pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [0.1.0] - unreleased

- **`build.base` is core's from metamodel 1.4.** Core registers `build.base` and `build.image`
  and lets an app hold one build (ADR-0070), so this pack's `build.dockerfile`, `.command` and
  `.static` extend core's base and the pack requires metamodel 1.4. Each still declares
  `@watchInclude` and `@watchExclude`, and an app still has at most one build of any kind: core's
  loader now enforces that bound (`ERR_TOO_MANY_OCCURRENCES`, counting a build the app inherits
  through `extends`), so the pack no longer checks it itself. `readBuild` also reads
  `build.image @repository`.

- **First version.** `environment.standing`, `.ephemeral`, `.local`; `build.dockerfile`,
  `.command`, `.static` (at most one per app); `runtime.process`; the abstract `deployment.base`
  a platform pack specialises; `value.literal` and `value.ref`. A deployment's `@app` and
  `@environment` and a `value.ref`'s `@producedBy` are resolved at load (`ERR_DELIVERY_UNRESOLVED_REF`);
  `@secrets` and `@setting` are names only. A deployment holds one value per `@setting`
  (`ERR_DELIVERY_DUPLICATE_SETTING`) and a model one deployment per (`@app`, `@environment`)
  (`ERR_DELIVERY_DUPLICATE_DEPLOYMENT`). TypeScript port.
- An abstract deployment (`"abstract": true`) is a template for the deployments that extend it:
  the one-deployment-per-(`@app`, `@environment`) check skips it, so a base that names an
  environment no longer collides with its own child.
- `@watchInclude` on every `build.*`, beside `@watchExclude`: the paths whose change starts a
  build, for an app that lives in one directory of a monorepo.
- `@path` on `value.ref`: a path appended to a URL output (`/api`), for a setting that addresses
  one context of another app.
- `readBuild(app)` and `readProcesses(app)`: an app's build and processes as plain records, for a
  platform pack's generator to read instead of decoding the attributes itself.
- `ERR_DELIVERY_UNSUPPORTED_OUTPUT`: a `value.ref` that asks for an output its producer does not
  have fails the load: `@path` on an output that is not a URL, an app asked for its `url`, `user`
  or `password`, or for its `port` or `privateUrl` when no process declares a `@port`.
