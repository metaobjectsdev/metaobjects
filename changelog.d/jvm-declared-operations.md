- **Java and Kotlin: routes for declared operations (`service` and `service-routes`).** A command or
  query under an `api.operational` (ADR-0066) is now mounted by both JVM ports, as TypeScript's
  `service-routes` mounts it, at its `binding.rest` method and path (or the derived one). Per metadata
  package the `service` generator writes `<Stem>Bodies` (the interface you implement, one method per
  operation), `<Stem>Policy` (when an operation asks a permission) and the generated `<Stem>Service`,
  which asks the policy and then calls your body. `service-routes` writes a Spring `<Stem>ServiceRoutes`
  over it: it reads the input from the body, or from the query string for a GET or DELETE, fills a
  keyed operation's key from the path, and refuses an undeclared key (`400 unknown_fields`) or a failed
  constraint (`400 validation`, every issue listed) before the permission point (`403 forbidden`). A
  body refuses with one of the operation's `@errors` as `409`, and a command with no output answers
  `204`. Both generators are ejectable. The JVM ports have no service layer yet, so an operation that
  needs one (`@transitions`, or a command that answers its target's row) is refused at generation with
  a message that names it, and a keyed body reads its own row. The service layer will sit under
  `<Stem>Service` without changing the interfaces you implement. Kotlin's generator registry gains the
  `service` layer to match. Gated by the new api-contract `operations/` sub-corpus (9 scenarios), run
  in the TypeScript, Java and Kotlin generated lanes. See `docs/ports/java.md` and
  `docs/ports/kotlin.md`, "Declared operations". No metadata vocabulary changes.
