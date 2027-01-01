# ADR-0077: How the Terraform for AWS is laid out

## Status

**Proposed** (2026-12-31). Built in `packs/terraform-aws`, a preview that has never run on a real AWS account.

In one line: a stack's directory, its state key and its Terraform names cannot be changed cheaply once
somebody has applied it, so they are decided here before anybody does.

## Context

[ADR-0070](ADR-0070-systems-estates-and-apis.md) says Terraform targets AWS. The first part of that pack writes
the shared resources of a system; roles, services, jobs and publishing follow. Terraform remembers what it made
under an address (`aws_rds_cluster.db`) in a state file with a key. Change either in a later version of the
generator, and an adopter's next plan deletes a database and makes an empty one.

## Decision

1. **One stack for what a system's apps share, and later one per app.** The directory is
   `deploy/<platform>/<environment>/<target>/<system>/shared/`, and an app's will be `…/<system>/apps/<app>/`.
   Reason: deploying one app must never plan a change to a database.
2. **Each stack has its own state**, in one S3 bucket per target, under
   `[<prefix>/]<environment>/<target>/<system>/shared/terraform.tfstate`, locked by S3 itself.
   Reason: two people working on two systems never wait for each other, and a broken state is one system's.
3. **A resource's Terraform name is its name in the model in snake case.** Its own parts add a suffix
   (`confirmations_dead_letter`). Reason: the model is what a reader knows, and no counter can shift it.
4. **Stacks pass values through two outputs**: `lookups` (what was looked up) and `resources` (each shared resource by its
   name in the model). A key is added and never renamed. Reason: later stacks and an adopter's own read them.
5. **What an AWS team already has is looked up, never made**: network, load balancer, state bucket, deploy role,
   alarm topic, and each resource with `provision: "existing"`. Such a resource needs its name in the settings and gets no
   `resource` block. Reason: a generator that can make a network can also delete one.
6. **A missing setting or lookup fails with the setting's name.** `meta gen` lists every bad key at once. In Terraform a
   list lookup carries a condition whose message starts with the setting; where AWS has no list to ask, the setting stands
   on the line that Terraform prints. The state bucket is the exception: `terraform init` opens it before any lookup.
7. **Plain Terraform, no Terragrunt.** The settings already hold what differs between environments, and `meta gen` writes
   each stack out in full. A second tool would only repeat that. The emitter value is `terraform`.
8. **Exact versions**: the provider to the patch, Terraform to its minor. The adopter's lock file adds the
   hashes. Reason: the same files give the same plan next month.
9. **Checked without AWS.** Each stack carries a `terraform test` with a mocked provider, and CI runs it without network.

## Consequences

- The outputs, the paths and the names are a contract from the first apply on. Changing one needs `moved` blocks or a state
  move, and a line in the pack's changelog.
- Renaming a resource in the model renames it in Terraform. `@renamedFrom` ([ADR-0076](ADR-0076-renamed-from.md)) could write the
  `moved` block; that is not built.
- More stacks mean more `terraform apply` runs, in an order: `shared` first.
- A mocked plan shows that the files fit the provider's schema. It does not show that AWS accepts them. The pack
  stays `preview` until a real account has.

## Not chosen

- **One stack per environment.** Fewer runs, but every app's deployment would lock and plan every database.
- **Terraform workspaces for environments.** The environment would then be a word somebody types before `apply`, not a directory.
- **Reading the values of another stack from its state.** The pack writes outputs and leaves how to read them to the stacks
  that need them.
