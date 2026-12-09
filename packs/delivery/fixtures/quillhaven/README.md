# Quillhaven: the estate half

Where Quillhaven's systems run: the `quillhaven-estate` repository of the round-2 design (Part 2),
in the delivery pack's words (ADR-0070, calls 3 to 6). Its systems half, the six repositories of
systems, apps, resources, roles, grants and APIs, is the shared corpus
`fixtures/systems-conformance/quillhaven/`; this half uses the delivery pack's vocabulary, so it
lives with the pack and runs in TypeScript only (ADR-0069).

The four files under `estate/` are the design's, unchanged:

| File | What it says |
|---|---|
| `meta.locations.yaml` | Two jurisdictions (`EU`, `US`), four regions, ten zones, in the company's own words |
| `meta.environments.yaml` | Production, Staging, Preview (ephemeral) and Development |
| `meta.production.yaml` | What runs where in Production: 6 system deployments, 1 app deployment, 14 provisions |
| `meta.lower-environments.yaml` | Staging, Preview and Development: 8 system deployments, single region each, no provision |

## How a runner loads it

The estate repository imports every system package, not only the contracts. A runner loads, as
one model and strict, each `*.yaml` under `fixtures/systems-conformance/quillhaven/repos/<repo>/metaobjects/`
(repositories, then files, in name order) followed by the four estate files, with the core
providers, `metaobjects-systems` and `metaobjects-delivery`. Each package is loaded once, from the
repository that owns it. The load has no error.

The TypeScript runner is `packs/delivery/typescript/test/quillhaven.test.ts`.
`UPDATE_ESTATE_CONFORMANCE=1` rewrites `expected/verify.json` from the rules instead of comparing;
review that diff, because it is the contract.

## `expected/verify.json`

What the placement rules say about the unchanged estate:

- `findings`: every finding of the delivery pack's `placement` model rule, in order, as
  `(severity, code, path)`, `path` being the node's package-qualified dotted address. Empty: the
  base raises nothing.
- `derivedProvisions`: the provisions nobody wrote (rule P3), each `(environment, resource,
  location)` as resolution keys, sorted. A resource an app uses from a single region where no
  `provision.resource` of it is kept is provisioned there. There are **52**.

The round-2 design's text says 46. Its own prototype checker (its appendix), run on its own
Part 2 files, derives 52, the same list as here, entry for entry: the 46 is a stale count. Each
deployment in one region derives one entry per resource its apps use: 10 in Development
(Parcels 8, Rates 2), 8 in Preview, 23 in Staging (Parcels in two regions, Rates, Ledger,
Wayfinder) and 11 in Production (Wayfinder in two regions, and the seven Parcels resources of
the EU copy that have no provision node).

## What an app uses

A deployment binds to the provisions of the resources its apps use (rule P6): every resource the
app's `@runsAs` role holds a grant on (`grant.api` names an API, not a resource), and every
resource of the app's own system that `@carries` an API the app `@provides`.

## The rules

From the round-2 design's section 1.5 and round 3's section 3.2. All are model rules of the
delivery pack, reported by `meta verify` at `error`; none is a load error.

| Rule | Code |
|---|---|
| P1. A deployment over more than one region states `@mode` | `ERR_DEPLOYMENT_MODE_UNDECLARED` |
| P2. One app is deployed at most once per region per environment; a `deployment.app` replaces its system's deployment for that app in the regions they share | `ERR_DEPLOYMENT_OVERLAP` |
| P3. A resource used from one region with no provision node is provisioned there | derived, `derivedProvisions` |
| P4. A provision over more than one region states `@replication`; a resource used from a deployment over more than one region has a provision there | `ERR_REPLICATION_UNDECLARED` |
| P5. `multiWriter` states `@consistency` | `ERR_CONSISTENCY_UNDECLARED` |
| P6. A deployment binds to at most one provision of each resource it uses that shares a region with it | `ERR_PROVISION_AMBIGUOUS` |
| P9. A `deployment.app` does not make a job `activeActive` | `ERR_JOB_ACTIVE_ACTIVE` |
| P11. `multiWriter` with `strong` has at least three separate sites, counted from the copies (regions when they span regions, zones when they are in one); a `@witness` adds one site only when it is separate: outside every copy region, or for copies in one region, in another region or a zone they do not hold | `ERR_STRONG_QUORUM` |
| A `@witness` only with `multiWriter` and `strong` | `ERR_WITNESS_WITHOUT_STRONG` |
| A `@witness` of a provision over several regions sits in a region that holds no copy | `ERR_WITNESS_NOT_SEPARATE` |

P11 counts sites from the copies and the witness as one vote at most. This corrects the round-3
design's counting, which chose regions or zones from the copies and the witness together and
counted a region witness as every zone of its region.

Three cases pin it: `strong-agreement-across-two-zones-with-a-witness-in-another-region` (two
zones and a witness in another region pass), `strong-agreement-in-one-region-with-a-witness-in-another`
(adding a witness never breaks a quorum) and `one-copy-and-a-witness-in-its-own-region` (one copy
and a witness of its own region is two sites at most, `ERR_STRONG_QUORUM`).

P7 and P8 (residency), P10 (`ADV_ACTIVE_ACTIVE_SINGLE_WRITER`), `ADV_PROVISION_UNUSED`, a mode on a
single region and the address list read the same placements and come with the residency rules.
A witness of confined data placed outside its jurisdiction is P7's.

## `cases.json`

One change to the estate's files per case, applied in memory, and every finding it raises:

```jsonc
{ "cases": [ {
  "name": "…",                    // kebab-case, the contract
  "about": "…",                   // prose
  "stage": "verify",              // every case here is a meta verify case
  "changes": [ … ],               // applied in order
  "expectError": "ERR_*",         // OPTIONAL: the code the case is about; absent on a case that must pass
  "expectFindings": [ { "code": "ERR_*", "path": "quillhaven::estate::…" } ]   // every finding, in order
} ] }
```

A change names a `file` under this directory (`estate/meta.production.yaml`) and a `node` as the
steps from the document root, each `type.subType:name`. The operations are `set` (`attr`,
`value`), `unset` (`attr`), `removeNode`, and `addChild` (`child`, one `{ "type.subType": { … } }`
entry; `node: []` adds it at the document root). Attributes are in the YAML authoring form, with
no `@`. A runner writes an edited file back as JSON text, which every YAML reader accepts.

A case pins every finding because one change can trip a second rule: giving the solver job two
regions also leaves Wayfinder's database used from two regions with no provision.
