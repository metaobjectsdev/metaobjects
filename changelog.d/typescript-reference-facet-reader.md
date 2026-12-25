- **The TypeScript loader reads and enforces the reference facet** (`ref` on a `type: "attr"` entry
  of a provider definition, `spec/metamodel-definitions.md`). A reference attribute can now say in
  data what it may name (target type, admitted subtypes, same system), and the loader checks it
  with no code per provider: the lookup is typed by the target, a dotted value resolves
  `System.child` and `pkg::System.child`, a bare value is looked for in the referrer's own
  containers first, and a value that names nothing (`ERR_REF_UNRESOLVED`), the wrong kind of node
  (`ERR_REF_WRONG_KIND`) or a node of another system (the facet's own code) is refused. The
  registry manifest writes `ref` only on an attribute that has one. The two default codes are in
  `fixtures/conformance/ERROR-CODES.json` and in the TypeScript, Python, Java and C# error-code
  catalogs. A provider that sets `TypeDefinition.references` in code: the descriptor's
  `targetSubType` (one name) is now `targetSubTypes` (a list), and `dottedFieldPath` is now
  `fieldPath` — the old names still work: the loader reads them as the new ones (typed
  optional and deprecated), both spellings with the same meaning are fine, and conflicting
  spellings error, naming the attribute and both settings. `errorCode` is optional.
