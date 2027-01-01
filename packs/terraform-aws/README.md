# terraform-aws pack

Terraform for AWS. For every target whose platform's `emitter` setting is `terraform`, the pack writes one
Terraform stack per environment, target and system. The stack looks up what an AWS team already has (the
network, the load balancer, the state bucket, the deploy role) and makes what the system's apps share: its
Aurora databases, S3 buckets and SQS queues. It reads the same model and settings as the
[`compose`](../compose/README.md) and [`systemd`](../systemd/README.md) packs, and registers no vocabulary of
its own. TypeScript only ([ADR-0069](../../spec/decisions/ADR-0069-independent-packs.md)).

**This is a preview, and it has never run on a real AWS account.** Its output is checked by Terraform itself
with a mocked AWS: format, validation and plans. A mock accepts what the real AWS may refuse, so read the plan
before you apply it. It is not on npm yet.

**This version writes no apps.** Services, jobs, their IAM roles, their variables and secrets, and publishing
from CI are not here. `unexpressed.md` lists what is missing, per stack.

The generator writes files and stops. MetaObjects never calls AWS and never runs Terraform.

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as terraformAwsProvider, terraformAwsFiles } from "@metaobjectsdev/pack-terraform-aws";

export default defineConfig({
  providers: [deliveryProvider, terraformAwsProvider],
  targets: { root: { outDir: "." } },
  generators: [terraformAwsFiles({ target: "root" })],
});
```

```jsonc
// .metaobjects/settings.json
{
  "targets": {
    "shop-eu": {
      "platform": "aws", "country": "IE",
      "region": "eu-west-1",
      "accountId": "111122223333",
      "vpc": "shop-network",
      "subnets": "Tier=private",
      "loadBalancer": "shop-apps",
      "stateBucket": "shop-terraform-state",
      "deployRole": "shop-deploy",
      "alarmTopic": "shop-on-call"
    }
  },
  "placement": [{ "target": "shop-eu" }],
  "platforms": { "aws": { "emitter": "terraform" } },
  "resourceDefaults": { "aws": {
    "rdb": { "product": "aurora-postgresql", "version": "17.5", "instanceClass": "db.t4g.medium" },
    "objectStore": { "product": "s3" },
    "queue": { "product": "sqs" }
  } }
}
```

## What is written

```
deploy/<platform>/
├── unexpressed.md                         what the files leave out, per stack
└── <environment>/<target>/<system>/
    └── shared/                            one Terraform stack, with a state of its own
        ├── versions.tf                    pinned versions, the state store, the account guard, the tags
        ├── lookups.tf                     what is already there
        ├── databases.tf  buckets.tf  queues.tf    only those the stack has
        ├── outputs.tf                     what other stacks read
        └── tests/plan.tftest.hcl          plans with a mocked AWS
```

Each app will get a stack beside `shared/`, in `apps/<app>/`, so deploying one app never plans a change to a
database. This version writes none.

To use a stack, run Terraform 1.17 (1.17.3 or later) in its directory: `terraform init`, `terraform plan`,
`terraform apply`. Commit the `.terraform.lock.hcl` that `init` writes. `terraform test` there needs no AWS login.

## The target's settings

| Key of `targets.<name>` | What it is |
|---|---|
| `region`, `accountId` | where the stack goes. Terraform refuses to run with a login of any other account |
| `vpc` | the VPC's id, or its `Name` tag |
| `subnets` | the private subnets: their ids with commas between, or one tag they share (`Tier=private`). A database needs two |
| `loadBalancer` | the name of the application load balancer, in that VPC |
| `stateBucket` | the S3 bucket that keeps Terraform's state |
| `stateRegion` | that bucket's region, when it is not `region` |
| `stateKeyPrefix` | a path to put in front of every state's key. **Two repositories that share a bucket need one each**, or an environment, target and system with the same names would share a state |
| `deployRole` | the name of the IAM role that deploys |
| `alarmTopic` | the name of an SNS topic. Without it the alarms are made and tell nobody |

`stateRegion`, `stateKeyPrefix` and `alarmTopic` are optional, the others required. Nothing in this table is ever
created. `meta verify` reports a key that no generator reads, so a misspelled one is found.

### When one is missing

- **In the settings.** `meta gen` writes nothing and lists every key that is missing or wrong, in one run:
  `ERR_TERRAFORM_SETTING: targets.shop-eu.vpc is not set: give the id (vpc-…) or the Name tag of the VPC to run in`.
- **In AWS.** `terraform plan` stops. For the network, the load balancer, the deploy role, and a queue or cluster
  that should already be there, the message starts with the setting:
  `targets.shop-eu.vpc is "shop-network": there must be exactly one VPC with this Name tag in account 111122223333, region eu-west-1.`
  AWS can look up a bucket, an SNS topic and a parameter group only one at a time, and Terraform then prints its own message.
  It shows the line that failed, which ends in the setting: `data "aws_sns_topic" "alarms" { # targets.shop-eu.alarmTopic`.
- **The state bucket** is the one exception. Terraform opens it in `terraform init`, before any lookup, so a missing
  one stops there with Terraform's message. That names the bucket and not the setting.

## The resources

Where each one goes is the delivery pack's placement: on a target where an app has a grant on it, or where a
`provision` puts it. Every setting below goes in `resourceDefaults`, `resources`, `environments.<Env>.resources` or
`environments.<Env>.provisions`.

**One that is already there** has `"provision": "existing"` and its name: `name` for a bucket or a queue, `cluster`
for a database. The stack looks it up, gives it no `resource` block and never changes it. The name has no default.

### `resource.rdb` on `aurora-postgresql`

One Aurora cluster per database: encrypted, on the target's subnets, with an administrator password that AWS makes and keeps
in Secrets Manager. Its security group lets nobody in; each app's stack will add its own rule.

| Setting | Meaning |
|---|---|
| `version`, `instanceClass` | required. A `version` that names its minor (`17.5`) stays on it; `17` takes the minor versions AWS moves it to. `db.serverless` is refused |
| `instances` | default 1. The first writes, the others read and take over |
| `backupDays` | 1 to 35, default 1. Aurora cannot turn backups off |
| `cluster`, `name` | the cluster's identifier (default `<environment>-<system>-<resource>`) and the database's name in it |
| `parameterGroup` | a cluster parameter group that is already there |
| `deletionProtection` | default true, and false in an ephemeral environment. A cluster outside one also leaves a last snapshot when it is deleted |

### `resource.objectStore` on `s3`

One bucket, closed to the public. `@publicRead` opens it for reading files, and not for listing them; an account that blocks public
buckets as a whole refuses that. `backupDays` keeps each replaced or deleted file for that many days. The default name is
`<environment>-<name in the names contract>-<account>-<region>`. In an ephemeral environment, deleting the bucket deletes
what is in it.

### `resource.queue` on `sqs`

One queue, ordered (`.fifo`) when the model says `@ordered`, and with `@deadLetter` a second queue that keeps failed messages for 14 days.

A queue hides a message while a reader works on it. When that time is shorter than the reader's own timeout, a second
reader gets the same message, so the two are held together:

| Setting | Meaning |
|---|---|
| `timeoutSeconds`, on the **app** that reads | the longest one message may take. A job's default is 30; a service has none, and `unexpressed.md` names one that has none set |
| `visibilityTimeoutSeconds` | default six times the slowest reader's timeout, which is AWS's advice, up to its limit of 43200. **One no longer than that timeout is refused** |
| `maxReceiveCount` | tries before a message goes to the dead-letter queue. Default 5 |
| `alarmAgeSeconds` | default 300, or the visibility timeout when that is longer |

Two alarms per queue: the oldest message has waited `alarmAgeSeconds`, and a message is in the dead-letter queue. A queue
without a dead-letter queue has the first only.

## Good to know

- **Renaming a resource in the model** changes its name in Terraform's state too. Without a
  [`moved` block](https://developer.hashicorp.com/terraform/language/moved) Terraform deletes the old one and makes a new one.
- **A standby copy** (`@replication: standby`) is not made: only the first location's is. Otherwise there is one for each
  target, also where several of a provision's locations (zones) share it, and nothing copies between targets.
  `unexpressed.md` says each of these.
- **An ephemeral environment** gets one stack, not one per branch.
- **Two names that would be the same** in AWS or in Terraform stop `meta gen` with `ERR_TERRAFORM_NAME_CLASH`.

## How it is checked

`fixtures/ferrypoint/` and `fixtures/quillhaven/` are two made-up companies. Their Terraform is committed in
`typescript/test/golden/`, and the pack's tests hold it to the generator byte for byte
(`UPDATE_GOLDEN=1 bun test` rewrites it). `scripts/ci-local.sh --only terraform` then gives every stack to Terraform in a
container without network: `fmt -check`, `validate` and `test`. It needs docker and no AWS account.

Why it is built this way: [ADR-0077](../../spec/decisions/ADR-0077-terraform-for-aws.md).
