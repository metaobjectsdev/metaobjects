- **deploy packs and sdk: names, existing resources, consumer groups, backups, settings homes and unread-key checks (TypeScript only).**
  - **Per-environment physical names:** `names.json` keeps its shape and stays byte-identical across
    settings files; its contract now states that `value` is the default name, an emitter may qualify
    or override it per environment, an app reads the variable and never the literal, and an emitter
    may omit a login or secret variable where the platform supplies identity (noting it in
    `unexpressed.md`). Every deploy pack (`compose`, `railway`, `cloudflare`, `systemd`) now reads
    `name` on a resource or provision and wires that physical name into app variables and created
    resources. A `name` holds letters, digits, `_`, `.` and `-` only and does not start with `.` or
    `-`, because it reaches generated scripts and file paths; anything else is `ERR_SETTINGS_INVALID`.
  - **Existing resources (`provision: "existing"`):** a reserved `provision` key (`"create"` default,
    or `"existing"`; any other value is refused with `ERR_SETTINGS_INVALID`) tells Compose, Railway,
    Cloudflare and systemd to omit creation, backup and removal while still wiring addresses and
    names. The retired `@managedBy` message now names `"provision": "existing"` as the replacement
    for `managedBy: external`.
  - **Per-app consumer groups:** stream and eventing consumer groups now derive as `<system>.<app>`
    rather than `<system>.<role>`, so two apps sharing one role never share a group by accident; an
    app's `consumerGroup` setting overrides the derived name.
  - **Unified backup settings:** `backupSchedule` (five-field UTC cron) and `backupDays` (whole
    number of days, `0` disables backups) are now the one pair of backup setting names across every
    pack; the old `backup` and `keepBackups` spellings fail with `ERR_SETTINGS_INVALID` naming the
    new keys. Compose, Railway and Cloudflare note them in `unexpressed.md`.
  - **New settings homes:** `.metaobjects/settings.json` now accepts top-level `apps.<app>` (for all
    environments, under `purpose` and `environment`), `environments.<Env>.resources.<resource>` (for
    one resource in one environment, under `provisions`), and `environments.<Env>.paths.<app>` (a
    list of route paths beside `hosts`, checked as an app rather than a jurisdiction).
  - **Unread settings reported (`WARN_SETTING_UNREAD`):** each deploy pack declares the settings
    keys it reads once on `Generator.settingsKeys`, and `meta verify` reports any key that no
    installed generator reads with its origin file, key path and nearest known key.

  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.

  Upgrading: replace `backup` with `backupSchedule` and `keepBackups` with `backupDays` in
  `.metaobjects/settings.json` (and `RESOURCE_SETTING_BACKUP` / `RESOURCE_SETTING_KEEP_BACKUPS`
  with `RESOURCE_SETTING_BACKUP_SCHEDULE` / `RESOURCE_SETTING_BACKUP_DAYS` in any custom code
  importing from `@metaobjectsdev/pack-systemd`).
