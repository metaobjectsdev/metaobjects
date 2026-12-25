- **Contributor checks: `--affected` tests only the languages a change touches.**
  `scripts/ci-local.sh --affected` used to run every language for a change to `docs/`, `fixtures/`,
  `spec/`, `scripts/` or an unlisted path. It now adds only the TypeScript build and conformance
  lane for those, and names the languages it skipped. The pull request checks still run every
  language for them. `MO_CI_FULL=1` still runs every lane locally.
