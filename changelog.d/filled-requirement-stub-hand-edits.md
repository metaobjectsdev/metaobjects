- **cli: filling in a generated requirement test no longer fails the hand-edit rule.**
  `meta init` writes `verify.handEdits: "fail"` and points new projects at `requirementTests()`,
  whose stubs tell you to write the test body inside them — so the first filled-in stub failed
  `meta verify --codegen`, with a remedy that said to delete the file and re-run `meta gen`. The
  generator now declares that its files are meant to be filled in by a person
  (`Generator.handFilled`, set by `requirementTests()`), and the gate leaves such files out of the
  list the hand-edit rule judges: the edit is the product's own instruction. The declaration is the
  generator's, not a folder's — stubs may be pointed anywhere with `target` or `path`, and another
  generator's file in the same folder still fails. A deleted requirement's stub, a missing stub,
  and a stub out of date because the requirement changed are still reported, on a fresh clone
  (committed hashes, gitignored snapshot bodies) as well.
  A project that ejected `requirement-tests` under 1.4.0 owns a copy without the line that sets
  this, and must add `generator.handFilled = true;` before the generator is returned.