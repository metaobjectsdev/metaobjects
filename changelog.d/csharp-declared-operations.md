- **C#: routes for declared operations (`service` and `service-routes`).** A command or query
  under an `api.operational` (ADR-0066) is now mounted by the C# port, as TypeScript's
  `service-routes` and the JVM and Python shells mount it, at its `binding.rest` method and path (or
  the derived one). Per metadata package the `service` generator writes `<Stem>Service.g.cs`:
  `I<Stem>Bodies<TActor>` (the interface you implement, one method per operation),
  `I<Stem>Policy<TActor>` (when an operation asks a permission) and the generated
  `<Stem>Service<TActor>`, which asks the policy and then calls your body. `service-routes` writes
  `<Stem>ServiceRoutes.g.cs`, a `Map<Stem>ServiceRoutes<TActor>(actorOf, prefix)` extension that
  mounts ASP.NET Core minimal-API endpoints. It reads the input from the body, or from the query
  string for a GET or DELETE, fills a keyed operation's key from the path, and refuses an undeclared
  key (`400 unknown_fields`) or a failed constraint (`400 validation`, every issue listed) before the
  permission point (`403 forbidden`). A body refuses with one of the operation's `@errors` as `409`,
  and a command with no output answers `204`. Both generators are ejectable; their helper runtime is
  the new `ServiceRuntime.cs` in `MetaObjects.AspNetCore`. C# has no service layer yet, so an
  operation that needs one (`@transitions`, or a command that answers its target's row) is refused
  at generation with a message that names it, as on the JVM and in Python. The api-contract
  `operations/` sub-corpus now runs in the C# generated lane too. See `docs/ports/csharp.md`,
  "Declared operations". No metadata vocabulary changes.
