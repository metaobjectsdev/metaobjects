# Changelog: systemd pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [0.1.0] - unreleased

- **A declared credential's store (ADR-0070 Amendment 3).** The README's "Kept in" names a declared
  credential's own store (`credentials.<pkg::System.credential>.store`) when the settings give one.
- **First version: an app as a systemd service (plan row HS1).** `systemdFiles()` writes, for every
  target whose platform's `emitter` is `systemd`, each app's unit files and a `deploy.sh` that builds
  a commit, copies it to a release directory of its own, migrates, swaps the `current` symlink,
  checks the health path and rolls back when the check fails. A target states its host, `system` or
  `user` scope and install root, and none is guessed (`ERR_SYSTEMD_SETTING`). An `app.job` schedule
  becomes a timer that elapses exactly when the cron expression does, or is refused
  (`ERR_SYSTEMD_SCHEDULE`). Each release records its project, version, git commit and repository, in
  a file and in the process's environment. `unexpressed.md` lists what a host still needs by hand.
  The `estate` lane of `scripts/ci-local.sh` deploys, swaps and rolls back in a throwaway container, where
  a deployed app also writes and reads a database as its own role (plan row T2).
- **An app's own variables (plan row W1).** `environments.<Env>.variables.<app>` in the settings joins the
  names contract's variables: a plain value is written in the unit, and `{ "key": "..." }` is listed for
  `app.env` with its store, which an environment may name for itself
  (`environments.<Env>.secrets.adopted`). The schedule reader moved to the delivery pack. Nothing changes for
  settings that have neither.
