- **Settings file: an app's own variables, and an adopted-key store per environment.**
  `environments.<Env>.variables` gives an app the environment variables no grant gives it, a plain
  value or the name of a key; `environments.<Env>.secrets.adopted` names that environment's store for
  keys somebody else issued. `resolveAdoptedStore` in `@metaobjectsdev/sdk` takes the environment as an
  optional second argument. See `docs/features/settings.md`.
