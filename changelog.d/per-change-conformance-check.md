- **`meta init` writes a per-change MetaObjects conformance check.** Two new files, rendered for
  the project's stack from the capability list the skills share, so every port's `agent-docs`
  command writes them too. `.metaobjects/conformance-check.sh` runs each declared port's `verify`
  and then its generator, which must leave the working tree unchanged (the generated code is
  current and committed), and prints the layers the change touches; it stops `npx` downloading a
  package the project has not installed. `.metaobjects/conformance-review.md` is what the gate's
  reviewer reads: it scopes the review to the touched layers (keyed on the generator registry's
  `layer`, with a path pattern per layer), flags a hand-written copy of anything the project's
  ports generate, never flags a capability they do not generate, and holds a requirement's
  `@status` to the commit that builds its code. The capability list's sections now carry
  `layers`, the joined list carries each row's hunt and layers, and the requirement rules gain
  "The ledger moves with the code". `meta init` still writes no CI configuration: wiring the
  script into a gate is the adopter's step (`docs/features/cli.md`, "Agent-context scaffold").
