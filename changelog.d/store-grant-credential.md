- **`@credential` on store grants (`grant.rdb`, `grant.keyValue`, `grant.objectStore`,
  `grant.document`, `grant.search`, `grant.queue`, `grant.stream`) in every port (ADR-0070
  Amendment 12).** The existing `@credential` attribute (previously on `role.*` and `grant.api`
  only) is now accepted on the seven store grants — not on `grant.volume` and not on `grant.base`
  — with the same reference facet (`targetType: "credential"`, `sameSystem: true`,
  `wrongSystemCode: "ERR_CREDENTIAL_OTHER_SYSTEM"`) and load errors (`ERR_REF_UNRESOLVED`,
  `ERR_REF_WRONG_KIND`, `ERR_CREDENTIAL_OTHER_SYSTEM`). It is written only for a key the model
  did not create. The `security` model rule (`WARN_CREDENTIAL_SHARED`) in TypeScript, C#, Java,
  Python and Rust now counts a credential named on a store grant as presented by that role. On a
  store grant, `@credential` is a statement for checks and reports and does not yet change the
  key name an app receives through `names.json`, `appVariables`, provisioning or the platform
  packs. New conformance fixtures `systems-store-grant-credential`,
  `error-ref-unresolved-store-grant-credential` and `error-store-grant-credential-other-system`,
  plus the Quillhaven verify case `a-store-grant-credential-shared-by-two-roles`.
  `metamodelVersion` stays `1.4`.
