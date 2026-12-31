# Changelog: terraform-aws pack

This pack's own changelog (ADR-0069). The root `CHANGELOG.md` records core only.

## [0.1.0] (preview)

Not published yet. It has never run on a real AWS account.

- **One Terraform stack per environment, target and system** for each target whose platform's `emitter` is `terraform`:
  pinned versions, an S3 state store with its own key, a guard on the account, and tags.
- **Lookups** of the network, load balancer, state bucket, deploy role and alarm topic. A missing one names its setting.
- **Shared resources:** Aurora PostgreSQL clusters, S3 buckets, and SQS queues with a dead-letter queue and alarms. One that
  is already there is looked up and never changed.
- **`unexpressed.md`** lists what each stack leaves out: all apps, their roles and variables, and every other kind of resource.
