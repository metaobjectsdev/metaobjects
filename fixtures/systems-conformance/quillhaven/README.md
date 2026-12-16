# Quillhaven: the systems half

A fictional parcel carrier and the companies around it, built to use every systems concept of
ADR-0070 at least once and to be awkward: systems that call each other in both directions, a
product bought from another company, data that may not leave a jurisdiction, and partners who
exchange files in every direction. The format and the arms are in the
[corpus README](../README.md).

## The cast

| Organization | What it is | Publishes metadata? | What Quillhaven does with it |
|---|---|---|---|
| **Quillhaven** | The carrier. Units: ParcelOps, Finance, Platform. | Yes | Owns three systems |
| **Corvid** | Sells a route planner as container images | Yes, the whole system | Calls it; deploys it in its own estate |
| **Larkspur** | A payments provider | Yes, the whole system | Calls its API |
| **Tidewell** | A customs broker | No | Writes a stub for it; exchanges files and events both ways |
| **Osprey** | A retail customer | No | Hands it tokens. Nothing of Osprey's is modelled but its name. |

| System | Owner | Resources | Provides |
|---|---|---|---|
| `quillhaven::parcels::Parcels` | Quillhaven.ParcelOps | rdb, keyValue, 2 × objectStore, document, search, queue, stream | 1 web API, 1 event API, 3 file APIs |
| `quillhaven::rates::Rates` | Quillhaven.Platform | rdb, keyValue | 1 web API |
| `quillhaven::ledger::Ledger` | Quillhaven.Finance | rdb, objectStore, queue | 1 web API, 1 file API |
| `corvid::wayfinder::Wayfinder` | Corvid | rdb, keyValue | 1 web API |
| `larkspur::pay::Pay` | Larkspur | none declared | 1 web API |
| `tidewell::Brokerage` | Tidewell | none declared | 1 file API |

Every call between systems is a `grant.api`; no grant names another system's resource. Parcels
and Ledger call each other (Parcels records charges in `LedgerApi`; Ledger consumes
`ShipmentEvents`), which is the case that makes contract packages necessary.

## Repositories and what each imports

| Repository | Packages | Imports (dependency name) | Publishes |
|---|---|---|---|
| `quillhaven-common` | `quillhaven`, `tidewell` (stub), `osprey` (stub) | nothing | `quillhaven-common`: all three |
| `larkspur-pay` | `larkspur::pay` | nothing | `larkspur-pay` |
| `corvid-wayfinder` | `corvid::wayfinder` | nothing | `corvid-wayfinder` |
| `quillhaven-rates` | `quillhaven::rates::api`, `quillhaven::rates` | `quillhaven-common` | `quillhaven-rates-api`: the contract only |
| `quillhaven-parcels` | `quillhaven::parcels::api`, `quillhaven::parcels` | `quillhaven-common`, `quillhaven-rates-api`, `quillhaven-ledger-api`, `corvid-wayfinder` | `quillhaven-parcels-api`: the contract only |
| `quillhaven-ledger` | `quillhaven::ledger::api`, `quillhaven::ledger` | `quillhaven-common`, `quillhaven-parcels-api`, `larkspur-pay` | `quillhaven-ledger-api`: the contract only |

`publish.json` has a seventh entry, `tidewell`: the stub's facts as Tidewell would publish them
the day it does. No repository depends on it; the case `the-stub-gives-way` adds it.

- **Parcels and Ledger import each other's contract package and not each other's system
  package.** A contract package names nothing outside itself, so it publishes from its one file
  before the other side exists.
- **A system package is invisible to a repository that imports only the contract.** Ledger cannot
  name Parcels' stream, and Parcels cannot name Rates' database: the reference does not resolve
  (cases `a-grant-on-a-stream-only-the-contract-shows`, `a-grant-on-a-database-only-the-contract-shows`).
- **Corvid publishes its whole package**, so Parcels can see Wayfinder's database. A grant on it
  is refused for crossing systems (`a-grant-on-another-systems-database`).

## Scenario index

| Scenario | Where |
|---|---|
| Several organizations, units | `quillhaven-common/metaobjects/meta.org.yaml`; Larkspur and Corvid in their own repositories |
| A system known only by its contract | `tidewell::Brokerage`, a stub in `meta.tidewell.yaml` |
| An outside party with no system | Osprey: `role.token ospreyOrders` in Parcels, `ospreyFinance` in Ledger, each `heldBy` |
| Every resource kind but `volume` | Parcels; `resource.document` with `source.document`, `resource.search` with `source.search` |
| Web, event and file APIs | `meta.parcels.api.yaml`: `api.operational`, `api.eventing` (Kafka), `api.batch` over SFTP and an object store, in and out |
| A file API we deliver to | `tidewell::CustomsFilingIntake`, PGP, adopted key `credential.secret tidewellSftp`, issued by Tidewell |
| A job extracting a materialized view | Parcels `manifestExport` (`DailyManifestLine`), Ledger `settlementExport` (`WeeklySettlement`), with `maintain: true` grants |
| People, groups, a pipeline token | Parcels `role.group support` and `role.user dana`; Ledger `auditors`; Rates `role.token ci` |
| A prebuilt image from another company | `build.image` on Wayfinder's `planner` and `nightlySolve` |
| A role and an app with one name | `role.service api` and `app.service api` in Parcels, Rates and Ledger: references resolve by the kind the attribute allows |

## Where this differs from the round-2 design

The files are the design's Part 2, with these changes to load on main's vocabulary:

- **`PaymentsApi.getCharge` and `ShipmentApi.trackShipment`** had a key in their REST path
  (`/v2/charges/{chargeId}`, `/shipments/{trackingNumber}`). On main a path placeholder must be
  the primary key of the operation's target entity, and neither API has one: a contract package
  declares values, not entities (`ERR_BINDING_PATH_MISMATCH`). Each now takes the key as its input
  value (`ChargeLookup`, `TrackingLookup`) at `/v2/charges/lookup` and `/shipments/track`.
- **`SettlementFeed.weeklySettlement @availableBy`** is `Mon 06:00`, not `06:00`: a weekly promise
  names its day (round 3). The case `a-weekly-export-without-a-day` keeps the design's spelling.

## Not covered here, and why

| Not covered | Why |
|---|---|
| The estate repository, settings and setups | The delivery pack's vocabulary, TypeScript only (ADR-0069). The estate repository and the placement rules' cases are the delivery pack's corpus, `packs/delivery/fixtures/quillhaven/`; settings and setups come with the settings rules |
| `ERR_API_NOT_CARRIED`, `ERR_API_NO_PROVIDER`, `ERR_API_TWO_PROVIDERS`, the extract chain, `ADV_ADOPTED_KEY_UNNAMED`, `ADV_MATVIEW_NEVER_REFRESHED` | Whole-model rules, raised by `meta verify` once the rule hook exists; they join `cases.json` as `"stage": "verify"` |
| A stub left in place beside the company's own package | The design expected `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`. On main a local node with the same name as a dependency node merges with it, so that refusal covers only new nodes, and the stub fails with `ERR_MERGE_CONFLICT` only because it spells a reference (`owner: Tidewell`) differently from the published form (`tidewell::Tidewell`). Pinning that would pin the spelling, not a rule. The case `the-stub-refuses-a-publisher-beside-it` keeps the design's expectation, marked `knownGap`, so runners skip it until the ownership rule is decided. |
| `resource.volume`, multi-region facts | Untouched by the systems rules, or estate facts |
