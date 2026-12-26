- **An app can now be given a storage volume.** `grant.volume` on the role an app runs as names a
  `resource.volume` and says `access: read` or `readWrite`. The app reads the path from
  `<VOLUME>_PATH`. The Compose, systemd and Railway packs mount it; the Cloudflare pack refuses,
  because a Worker has no lasting disk. All five metamodel registries, and Rust's, load the word.

  Upgrading: a model that declares no volume needs nothing. For each `resource.volume`:
  1. Add `grant.volume: { resource: <volume>, access: readWrite }` to the role of each app that
     writes it, and `access: read` for each that only reads. An app with no `runsAs` needs a role
     first.
  2. In the app, read `<VOLUME>_PATH` instead of a fixed path. If you cannot change the image, set
     `resources.<volume>.mountPath` to the path it expects.
  3. If you set `<VOLUME>_PATH` yourself under `environments.<Env>.variables`, remove it, or
     `meta verify` reports `ERR_NAMES_CLASH`.
  4. If you added the mount to a generated file by hand, remove that edit before you run
     `meta gen`. Your data stays: the Docker volume and the host directory keep their names.
  5. systemd system units: an app that is run as a command and writes a volume needs
     `apps.<app>.user`. Run the volume's `provision.sh` before the deploy: a unit does not
     start while the directory is missing.
  6. Railway, if you created the volume by hand: run `railway config pull`, then set the volume's
     `name` and `mountPath` to what it shows, before you apply. Read the plan, and stop if it
     deletes or detaches a volume.
  7. `meta verify` now checks the volume's `@residency` and regions where its apps run.
  8. Remove `product` from a volume's settings on Compose, systemd and Railway: they make the
     volume themselves, and refuse a product.
