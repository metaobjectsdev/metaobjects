- **`meta gen` merges a hand edit on a fresh clone.** The snapshot bodies in
  `.metaobjects/.gen-state/` are gitignored, so a clone or a CI runner had nothing to merge an
  edited generated file against and refused it. `meta gen` now rebuilds the last generated text
  from the metadata committed at HEAD, in memory, and merges when that text hashes to the
  committed `.hashes/` record. It reads HEAD only, so a shallow clone works. The file is still
  refused, with the same message, when there is no git repository or commit, when the generators
  or the config differ from HEAD, or when the hash does not match. TypeScript only.
