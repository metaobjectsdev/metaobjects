# Changelog: compose pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [0.1.0] - unreleased

- **First version: Compose, one site (plan row C1).** `composeFiles()` writes a Docker Compose
  project per environment, system and target for every target whose platform's `emitter` is
  `compose`: PostgreSQL for `resource.rdb`, Valkey for `resource.keyValue`, a named volume for
  `resource.volume`, and each `app.service` and `app.job` with the names contract's variables.
  `provision.sh` runs the delivery pack's provisioning script for each database, sets each login's
  password, and creates a Valkey user per role granted on each cache, reading every password from
  the environment. `README.md` lists each project's variables with the secret store the settings
  keep them in; `unexpressed.md` lists what one site does not carry. Two services that would share a
  name are refused (`ERR_COMPOSE_SERVICE_CLASH`).
