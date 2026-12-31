- **cli: the `meta gen` hint before the first migration covers a database that already has tables.**
  It named one command, with `--apply`, for every project. It now keeps that command for a new
  database and names `meta migrate --from-db --db <url> --dialect <d> --dry-run` for an existing one,
  which only shows the plan, and says that tables missing from the model show up as drops.
