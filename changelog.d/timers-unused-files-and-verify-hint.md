- **TypeScript codegen and cross-port `verify` output.**
  - `service`, `service-routes`, and `service-routes-hono` now skip declared operations owned by a
    library whose manifest declares a TypeScript runtime package (`runtime.typescript`), so opting
    into `"timers"` no longer emits unused `metaobjects/timers/service/*` or
    `metaobjects/timers/transport/*` files while `GET /timers` and `GET /timers/page` keep working
    from `@metaobjectsdev/runtime-ts` and entity-backed libraries (`ai/db`, `audit/db`) keep their
    generated services and transports. Generated-output change — regenerate to pick it up; three-way
    merge preserves hand edits.
  - `verify` in the Java/Kotlin Maven plugin (`mvn metaobjects:verify`), C# (`dotnet meta verify`),
    and Rust (`cargo meta verify`) now rewrites the Node-only `meta upgrade --apply` hint on
    `WARN_DEFAULT_IS_EXPRESSION` and `WARN_CREDENTIAL_BY_VIEW` to edit the model file and re-run
    that tool's own verify command. The Rust loader's `ERR_INVALID_INDEX` message for an index that
    declares both `@fields` and `@expr` no longer names `meta upgrade --apply`.
