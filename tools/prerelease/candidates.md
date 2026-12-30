# Staged candidates

One row per `bun run prerelease:publish` that published or was cut short. The columns, and the rule
to commit each row, are in docs/features/prerelease.md, section 2a.

## Packs

The packs have their own numbers and are published by `scripts/pack-prerelease.mjs`, which writes no row; add
one by hand. The core table stays last, because the core script adds its row at the end of this file.

| Pack | Candidate | Commit | Date (UTC) |
|---|---|---|---|
| config | 0.1.0-rc.2 | not known; same `src`, `dist` and changelog as `e31e01553aaa` | 2026-12-27 22:17 |
| delivery | 0.1.0-rc.2 | not known; same `src`, `dist` and changelog as `e31e01553aaa` | 2026-12-27 22:17 |
| cloudflare | 0.1.0-rc.2 | not known; same `src`, `dist` and changelog as `e31e01553aaa` | 2026-12-27 22:17 |
| files | 0.1.0-rc.2 | `e31e01553aaa` | 2026-12-28 15:11 |
| compose | 0.1.0-rc.1 | the commit that merged this row into `main` | after that merge |
| railway | 0.1.0-rc.1 | the commit that merged this row into `main` | after that merge |
| systemd | 0.1.0-rc.1 | the commit that merged this row into `main` | after that merge |
| config | 0.1.0-rc.4 | `fa9ec22cb273` | 2026-12-30 20:34 |
| delivery | 0.1.0-rc.4 | `fa9ec22cb273` | 2026-12-30 20:34 |
| files | 0.1.0-rc.4 | `fa9ec22cb273` | 2026-12-30 20:34 |
| railway | 0.1.0-rc.3 | `fa9ec22cb273` | 2026-12-30 20:34 |
| systemd | 0.1.0-rc.3 | `fa9ec22cb273` | 2026-12-30 20:34 |
| compose | 0.1.0-rc.4 | `e27557b4d3a6` | 2026-12-30 20:40 |
| cloudflare | 0.1.0-rc.5 | `e27557b4d3a6` | 2026-12-30 20:40 |

## Core

| Candidate | Commit | Date (UTC) | Registries |
|---|---|---|---|
| 1.3.0-rc.1 | `b7fc968cc2d7` | 2026-11-26 12:13 | npm, python, csharp, java |
| 1.3.0-rc.2 | `2657fe124ae3` | 2026-11-27 04:01 | npm, python, csharp, java |
| 1.3.0-rc.3 | `5b524d2692a5` | 2026-11-28 23:31 | npm, python, csharp, java |
| 1.3.0-rc.4 | `90ae22ee288c` | 2026-11-29 08:49 | npm, python, csharp, java |
| 1.3.0-rc.5 | `0f1e8055b6d1` | 2026-11-30 16:14 | npm, python, csharp, java |
| 1.3.0-rc.6 | `94e4475ffa7d` | 2026-12-01 06:25 | npm, python, csharp, java, rust |
| 1.4.0-rc.1 | `6fb6c473ba20` | 2026-12-09 00:23 | npm, python, csharp, java, rust |
| 1.3.5-rc.1 | `dc3e9225a90f` | 2026-12-22 03:18 | npm, python, csharp, java, rust |
| 1.3.5-rc.2 | `df28f2dbb86d` | 2026-12-22 09:00 | npm, python, csharp, java, rust |
| 1.4.0-rc.2 | `f9ac9edb4762+dirty` | 2026-12-24 11:00 | npm |
| 1.4.0-rc.3 | `e40d5ad6b3c3` | 2026-12-24 13:21 | npm |
| 1.4.0-rc.4 | `9fb68371e215` | 2026-12-25 10:23 | npm |
| 1.4.0-rc.5 | `fd93ffdca57d` | 2026-12-27 21:20 | npm, python, csharp, java, rust |
| 1.4.0-rc.6 | `e31e01553aaa` | 2026-12-28 15:11 | npm, python, csharp, java, rust |
| 1.4.0-rc.7 | `fe1fb0c9f87e` | 2026-12-28 17:12 | npm, python, csharp, java, rust |
