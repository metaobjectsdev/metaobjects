- **Contributor checks: the Rust lane can reuse compiled crates between checkouts.** When
  `sccache` is installed, the `rust` lane of `scripts/ci-local.sh` compiles through it, with one
  cache of at most 10 GB for every checkout. It is optional: without it the lane runs as before.
