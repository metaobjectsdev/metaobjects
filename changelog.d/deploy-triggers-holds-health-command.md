- **core systems vocabulary and deploy packs: job triggers (`@onMessages`, `@onEvents`, `@onFiles`), held tokens (`role.service @holds`), and command health checks (`runtime.process @healthCommand`).**
  - **What starts a job (`app.job`, all six ports):** `@onMessages` (list of `resource.queue`, same
    system, `ERR_TRIGGER_OTHER_SYSTEM`), `@onEvents` (list of `operation.event`, any system), and
    `@onFiles` (list of `resource.objectStore`, same system, `ERR_TRIGGER_OTHER_SYSTEM`) declare
    what launches a job beside `@schedule`. A job may combine several and a schedule too; a grant
    never starts an app, and a job with none of these and no `@schedule` runs only when someone runs
    it. A new core `triggers` model rule in `meta verify` (`ERR_TRIGGER_NOT_GRANTED`, all ports)
    checks that the job's `@runsAs` role (directly or through `@memberOf` groups) holds a consuming
    or reading grant on each trigger target.
  - **Who holds another system's token (`role.service @holds`, all six ports):** a typed list of
    `role.token` nodes the service role presents. The loader refuses any token whose `@heldBy` does
    not name the service role's system (`ERR_TOKEN_NOT_HELD_BY_SYSTEM`), and `@heldBy` stays scoped
    to organizations and systems. The delivery pack emits the held token's variables and adopted
    secret keys (`keySource: "adopted"`) on the holding role's app, and `settings` requires an
    adopted secret store when a held token carries secrets.
  - **Health by command (`runtime.process @healthCommand`, delivery and platform packs, TypeScript
    only):** an array of strings for a process with no port, mutually exclusive with `@healthPath`
    (`ERR_DELIVERY_HEALTH_CONFLICT`), required to be non-empty and free of control characters
    (`ERR_BAD_ATTR_VALUE`). Compose
    writes it as the container's Docker `healthcheck` (`["CMD", ...]`) and `deploy.sh` /
    `control.sh` wait for Docker's health status; systemd runs it in its health step; Railway and
    Cloudflare list it in `unexpressed.md`. `app.service`'s description no longer states that every
    service listens on a port.
  - **Breaking: Cloudflare stops guessing queue consumers (`ERR_CLOUDFLARE_TRIGGER`).** `@metaobjectsdev/pack-cloudflare`
    now binds `queues.consumers` from `app.job @onMessages` rather than inferring them from
    `grant.queue @access: consume`. Any Cloudflare model where an `app.job` holds `grant.queue consume`
    without `@onMessages`, or where a non-job app (such as `app.service`) holds `grant.queue consume`,
    is refused with an error naming the app, the queue and the `onMessages` line to add. `@onFiles`
    and `@onEvents` are listed in `unexpressed.md` on Cloudflare, and all three triggers are listed
    in `unexpressed.md` on Compose, systemd and Railway.

  Upgrading: in any Cloudflare model that relied on `grant.queue @access: consume` to generate a
  `queues.consumers` entry, add `onMessages: [<queue>]` on the `app.job` (or move a consuming
  `app.service` to an `app.job` with `onMessages: [<queue>]` on the same Worker) and regenerate.
