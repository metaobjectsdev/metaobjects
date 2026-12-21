- **Python: routes for declared operations (`service` and `service-routes`).** A command or query
  under an `api.operational` (ADR-0066) is now mounted by the Python port, as TypeScript's
  `service-routes` and the JVM shells mount it, at its `binding.rest` method and path (or the derived
  one). Per metadata package the `service` generator writes `<stem>_service.py`: `<Stem>Bodies` (the
  `Protocol` you implement, one method per operation), `<Stem>Policy` (when an operation asks a
  permission) and the generated `<Stem>Service`, which asks the policy and then calls your body.
  `service-routes` writes a FastAPI `APIRouter` over it in `<stem>_service_routes.py`, wired with
  `dependency_overrides` for `get_service` and `get_actor`. It reads the input from the body, or from the
  query string for a GET or DELETE, fills a keyed operation's key from the path, and refuses an
  undeclared key (`400 unknown_fields`) or a failed constraint (`400 validation`, every issue listed)
  before the permission point (`403 forbidden`). A body refuses with one of the operation's `@errors`
  as `409`, and a command with no output answers `204`. Both generators are ejectable; their helper
  runtime is the new `metaobjects.codegen.runtime.service_runtime`. Python has no service layer yet, so
  an operation that needs one (`@transitions`, or a command that answers its target's row) is refused
  at generation with a message that names it, as on the JVM. The api-contract `operations/` sub-corpus
  now runs in the Python generated lane too, in both output layouts. One runner change rides along:
  owned generators that each emit the same file into the shared `_runtime/` package write it once
  instead of failing on a path collision. See `docs/ports/python.md`, "Declared operations". No metadata
  vocabulary changes.
