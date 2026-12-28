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
| `quillhaven::parcels::Parcels` | Quillhaven.ParcelOps | rdb, keyValue, 3 × objectStore, document, search, queue, stream | 2 web APIs, 1 event API, 3 file APIs |
| `quillhaven::rates::Rates` | Quillhaven.Platform | rdb, keyValue | 1 web API |
| `quillhaven::ledger::Ledger` | Quillhaven.Finance | rdb, objectStore, queue | 1 web API, 1 event API, 1 file API |
| `corvid::wayfinder::Wayfinder` | Corvid | rdb, keyValue, volume | 1 web API |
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
| Every resource kind | Parcels; `resource.document` with `source.document`, `resource.search` with `source.search`; `resource.volume roadGraph` in Wayfinder, which only `nightlySolve` mounts (`grant.volume` on its role) |
| Web, event and file APIs | `meta.parcels.api.yaml`: `api.operational`, `api.eventing` (Kafka), `api.batch` over SFTP and an object store, in and out |
| A file API we deliver to | `tidewell::CustomsFilingIntake`, PGP, adopted key `credential.secret tidewellSftp`, issued by Tidewell |
| A job extracting a materialized view | Parcels `manifestExport` (`DailyManifestLine`), Ledger `settlementExport` (`WeeklySettlement`), with `maintain: true` grants |
| People, groups, a pipeline token | Parcels `role.group support` and `role.user dana`; Ledger `auditors`; Rates `role.token ci` |
| A prebuilt image from another company | `build.image` on Wayfinder's `planner` and `nightlySolve` |
| Confined data and a public bucket | Parcels' `cache`, `labelJobs` and `events` and Ledger's `outbox` are `residency: confined`; Parcels' `site` bucket is `publicRead: true` |
| A key the other side issues | `credential.secret wayfinderApiKey`, `issuerSystem: corvid::wayfinder::Wayfinder`, presented by `role.service labelWorker` (`credential:`) |
| A lifecycle | `Shipment.status` in `meta.parcels.yaml`: ten states, twelve `transition.action`s, a guard `condition` (`releaseFromCustoms` needs `customsCleared`), one `public` transition (a recipient asks to collect) |
| Commands and queries over the lifecycle | `api.operational DepotApi`: `cancelShipment` and `requestRedelivery` claim the `cancel` and `redeliver` transitions (`transitions:`); `registerReturn` names its entity (`objectRef`); `exceptionQueue` and `statusCounts` answer lists (`many: true`); each declares its `errors` |
| Permissions and public operations | Every operation and transition names a `permission` or is `public: true`, because Parcels sets `rules.permissions.names: require`; the dependency contracts Parcels loads (Rates, Ledger, Wayfinder) name theirs too, because the gate judges every operation it loads |
| Strict business-rules settings | Parcels' `.metaobjects/config.json`: `rules.permissions.names: require`, `rules.lifecycle.commands: unclaimed`, `rules.lifecycle.create: initial`, `verify.lifecycle.unreachable: error` |
| An event API carried by a queue | Ledger `api.eventing ChargeEvents` (`chargeSettled`, keyed by `entryId`) on the `outbox` queue (`carries:`); its binding names no protocol, so each estate's queue product decides it |
| A role and an app with one name | `role.service api` and `app.service api` in Parcels, Rates and Ledger: references resolve by the kind the attribute allows |

## The verify cases

The core rules `meta verify` runs over the systems vocabulary (ADR-0070 Amendment 5) are pinned
by `expected/base-findings.json` (each committed repository raises no error; its security
advisories are pinned) and the `"stage": "verify"` cases of `cases.json`.

| Rule | Code | Cases |
|---|---|---|
| An API declared in the repository's own sources has one provider | `ERR_API_NO_PROVIDER`, `ERR_API_TWO_PROVIDERS` | `an-api-no-app-provides`, `an-api-two-apps-provide` |
| An eventing or batch API an app provides is carried by one resource of its system | `ERR_API_NOT_CARRIED` | `an-event-api-no-resource-carries`, `an-event-api-two-resources-carry` |
| The extract chain | `ERR_EXTRACT_NOT_GRANTED`, `WARN_MATVIEW_NEVER_REFRESHED` (the design's `ADV_`), `ERR_EXTRACT_SHAPE_MISMATCH` | `an-extract-from-an-ungranted-resource`, `an-extract-from-an-ungranted-schema`, `a-materialized-view-never-refreshed`, `an-extract-missing-a-promised-field` |
| A job's schedule keeps its batch API's promise | `ERR_SCHEDULE_BREAKS_PROMISE` | `a-schedule-after-the-promised-time`, `a-schedule-rarer-than-the-promise`, `an-import-scheduled-rarer-than-its-files` |
| A client app holds no backing-store grant | `ERR_CLIENT_STORE_GRANT` | `a-client-app-with-a-store-grant`, `a-client-app-with-a-volume-grant`, `a-client-app-with-only-an-api-grant` |
| A running service does not own a database schema (advice) | `WARN_SERVICE_RUNS_AS_OWNER` | `a-service-running-as-schema-owner`, `a-job-running-as-schema-owner` |
| One declared credential is not shared by two roles (advice) | `WARN_CREDENTIAL_SHARED` | `a-credential-shared-by-two-roles`, `a-credential-held-by-one-role`, `a-store-grant-credential-shared-by-two-roles` |
| A `grant.api` over a multi-operation API names its operations (advice) | `WARN_GRANT_ALL_OPERATIONS` | `a-grant-of-all-operations-on-a-multi-operation-api`, `a-grant-scoped-to-named-operations` |
| A job's `@onMessages`, `@onEvents` and `@onFiles` triggers are backed by grants on its `@runsAs` role | `ERR_TRIGGER_NOT_GRANTED` | `a-job-triggered-by-a-queue-without-consume-grant`, `a-job-triggered-by-an-event-without-api-grant`, `a-job-triggered-by-an-event-excluded-from-api-grant`, `a-job-triggered-by-a-file-without-read-grant` |

The provider rule runs over the repository's own sources only. Ledger imports Parcels' contract
package and not its system, so in Ledger's repository `ShipmentEvents` has no provider in sight,
and that is correct: the reader arm's clean run of `quillhaven-ledger` holds it. `tidewell::Brokerage`
declares no resource, as a system known only by its contract, so its file API is not judged for a
carrier.

`grant.api @operations` names operations of its API: a loader rule in every port since the typed
credential (`ERR_GRANT_OPERATION_UNKNOWN`), held here by the load case
`a-grant-names-an-operation-its-api-lacks`.

## The rules cases

The business-rules gate (ADR-0066) runs in arm 4 under each repository's own `rules` and `verify`
settings, and every repository raises no finding as committed. Two `"stage": "rules"` cases pin
what Parcels' strict settings refuse:

| Setting | Code | Case |
|---|---|---|
| `rules.permissions.names: require` | `WARN_PERMISSION_DERIVED_NAME`, raised as an error | `a-derived-permission-name-under-require` (the `dispatch` transition loses its `permission`) |
| `verify.lifecycle.unreachable: error` | `WARN_LIFECYCLE_UNREACHABLE_STATE`, `WARN_TRANSITION_UNREACHABLE`, raised as errors | `an-unreachable-state-under-error` (without `holdForCollection`, `awaitingCollection` and the `collect` transition out of it are unreachable) |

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
| `WARN_ADOPTED_KEY_UNNAMED` (the design's `ADV_ADOPTED_KEY_UNNAMED`) | Whether a provider is adopted depends on where the estate deploys it, which is the delivery pack's vocabulary. It is a delivery-pack rule (ADR-0070 Amendment 5); its case, `an-adopted-key-with-no-name`, is in `packs/delivery/fixtures/quillhaven/cases.json` |
| A stub left in place beside the company's own package | The design expected `ERR_DEPENDENCY_PACKAGE_NOT_OWNED`. On main a local node with the same name as a dependency node merges with it, so that refusal covers only new nodes, and the stub fails with `ERR_MERGE_CONFLICT` only because it spells a reference (`owner: Tidewell`) differently from the published form (`tidewell::Tidewell`). Pinning that would pin the spelling, not a rule. The case `the-stub-refuses-a-publisher-beside-it` keeps the design's expectation, marked `knownGap`, so runners skip it until the ownership rule is decided. |
| Multi-region facts | Estate facts |
| `app.client @runsAs` | Quillhaven's one client, the tracker, runs in a browser; a browser holds no service secret, so it runs as no role |
| `@memberOf` on a service, token or group role; `@credential` on a user | Dana is in `support` already. Putting another kind of role in a group changes the provisioning SQL the delivery pack writes and its hand-listed Postgres probes; no Quillhaven role needs one yet, and a person signs in rather than presenting a declared key |
