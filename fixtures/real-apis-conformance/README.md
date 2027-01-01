# Real API models

Published vendor API descriptions, held as metadata and checked end to end: the model loads,
code is generated from it, and the generated code compiles.

Every API here was published by its vendor under an open licence. Each API directory holds a
README naming the source, the exact revision it was taken at, the licence, and what was cut, and
a copy of the vendor's licence file from that revision.
Nothing here is a copy of a private file or a customer document.

## Two files per API, and why

```
meta.vendor.json         every shape the kept calls reach, plus the calls that carry
                         no key in their path. This must load, generate and compile.
calls-with-path-key.json the real calls that DO carry a key in their path, unchanged.
```

A real API describes its own operations in its own words. Many of them address a row by a key
that arrives inside the path — `/users/{userId}/messages/{id}`. The metamodel accepts a
placeholder in a path only when the call acts on a declared `object.entity`, and the
placeholders are exactly that entity's primary key. These models hold the vendor's shapes as
`object.value`, with no entity behind them, so such a path is refused even where the call's
input has a field of the same name.

So the two kinds are kept apart. `meta.vendor.json` holds what the metamodel can already say,
and the test requires it to load, generate and compile cleanly. `calls-with-path-key.json` holds
the rest verbatim, and the test adds it on top and requires the loader to refuse **exactly**
those calls, by name, with `ERR_BINDING_PATH_MISMATCH` — nothing more, nothing less.

When the metamodel can express a vendor's path key, those calls move into the vendor file and
the second file goes away. Until then the refusal is the honest result, and this corpus is what records it.

Gmail is the extreme case: every one of its operations sits under `/users/{userId}`, so its
vendor file holds twenty shapes and no calls at all.

## `known-faults.json`

Some faults are still present and are not this corpus's job to hide. Each line of
`known-faults.json` names an API, a language, the error, and one plain sentence. The test in
every language checks that each of its own lines **still fails** — so mending a fault means
taking its line out, and a line that stops reproducing fails the build.

## What is not here

No descriptions, no example values, no credentials, no captured traffic. Descriptions and
examples were stripped on the way in; everything else is the vendor's own document, cut to a
handful of calls and the shapes those calls reach.
