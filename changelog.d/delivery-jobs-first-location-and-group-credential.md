- **Delivery pack: jobs in an active-active system run at the first location only, and the address
  list includes credentials inherited through a role group.** `estateTargets` and `keptOf` now share
  one placement rule implementing P9: an `app.job` in an `activeActive` `deployment.system` is placed
  at the deployment's first location only (when the system deployment still holds that region under
  P2), so every platform emitter places the job once and a resource used only by jobs is not derived
  in other regions while resources shared with services stay there. The model rules of `meta verify`,
  the derived provisions and the address list follow the same rule: a job no longer raises
  `ERR_REPLICATION_UNDECLARED` for a second region or has an address entry from it. `addressList` now passes the
  owning role to `grantCredential(grant, owner)`, matching `checkAdoptedKeys` and `namesContract`, so
  a `grant.api` inherited through `@memberOf` keeps the `@runsAs` role's `@credential`.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.

  Upgrading: a job in a two-region active system now stands in one region — regenerate deploy files
  to remove the duplicate job and any job-only resource derived in the second region.
