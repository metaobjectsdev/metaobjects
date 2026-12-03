- **codegen-ts: a run with no project no longer fills the scratch directory.** `runGen` without a
  `projectRoot` keeps its gen-state in `$DEV_SCRATCH` (else the system temp directory) as
  `meta-gen-state-<pid>`, and removed it only on the process's `exit` event. A `bun test` process
  never fires `exit`, and neither does a killed one, so every test process that generated with no
  project left up to ~120 MiB behind; on a shared RAM-backed scratch area they ran it out of space.
  The first such run in a process now also removes leftover `meta-gen-state-<pid>` directories,
  and the first `runGen` of any kind in a process removes leftover `meta-gen-untracked-<pid>-…`
  ones: those that the current user owns, whose processes no longer exist and that have not
  changed for 15 minutes. `scripts/ci-local.sh` also gives each run its own `$DEV_SCRATCH`
  subdirectory and deletes it at the end, removing those of earlier runs that were killed.
