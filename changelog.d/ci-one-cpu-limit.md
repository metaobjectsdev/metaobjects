- **Contributor checks: one local run has one limit on processor cores.** `scripts/ci-local.sh`
  used to give every tool a worker limit of its own, and lanes running together added up. Now
  `MO_CI_CPUS` (default 8, never more than the machine has) is the limit for the whole run, and
  the lanes running together split it. `MO_CI_JOBS`, `MO_CI_PY_WORKERS`, `MO_CI_TS_WORKERS` and
  `MO_CI_JVM_FORKS` still win when you set them. GitHub's checks are unchanged.
