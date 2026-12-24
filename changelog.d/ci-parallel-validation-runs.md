- **Contributor checks: a base-comparison run no longer mutates every file, and two runs no longer
  break each other's Rust packaging check.** When validation reruns a failed test command on the
  base commit, the mutation step now skips, because there is no change to judge. Every other
  checkout whose base cannot be found still runs the full pass. `scripts/rust-publish-dry-run.sh`
  unpacks this workspace's crates into the checkout's own `target/`, so a run no longer deletes a
  folder that a parallel run is compiling from.
