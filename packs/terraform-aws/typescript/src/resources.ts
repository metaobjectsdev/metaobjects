/**
 * The resources a system's apps share, each kind in a file of its own: Aurora clusters, buckets,
 * queues. One that is already there is a lookup and gives no `resource` block.
 */
import { DEAD_LETTER_RETENTION_SECONDS } from "./constants.js";
import { attr, block, expr, type Block, type Expr, type Item, type Value } from "./hcl.js";
import { SUBNET_IDS, TOPIC_ARN, VPC_ID, literal, lookup, postcondition, type Lookup } from "./lookups.js";
import type { Bucket, Database, Queue, Stack } from "./plan.js";

/** What one kind writes: its file's blocks, its lookups, and each resource's entry in the `resources` output. */
export interface Written {
  readonly items: Item[];
  readonly lookups: Lookup[];
  readonly outputs: Record<string, Readonly<Record<string, Expr>>>;
}

const resource = (type: string, name: string, body: readonly Item[]): Block => block("resource", [type, name], body);
/** Each `attribute: reference` of `address`. */
const refs = (address: string, attributes: Readonly<Record<string, string>>): Record<string, Expr> =>
  Object.fromEntries(Object.entries(attributes).map(([key, name]) => [key, expr(`${address}.${name}`)]));

function write<T extends { readonly node: { readonly name: string } }>(list: readonly T[], one: (x: T) => { items?: Item[]; lookups?: Lookup[]; output: Readonly<Record<string, Expr>> }): Written {
  const out: Written = { items: [], lookups: [], outputs: {} };
  for (const x of list) {
    const { items = [], lookups = [], output } = one(x);
    out.items.push(...lookups.map((l) => l.block), ...items);
    out.lookups.push(...lookups);
    out.outputs[x.node.name] = output;
  }
  return out;
}

// ── Databases ────────────────────────────────────────────────────────────────

export const databases = ({ databases: list, place }: Stack): Written =>
  write(list, (d) => {
    const clusterOutput = (address: string, securityGroup: Expr): Record<string, Expr> => ({
      ...refs(address, { arn: "arn", cluster_resource_id: "cluster_resource_id", endpoint: "endpoint", reader_endpoint: "reader_endpoint", port: "port" }),
      database: expr(literal(d.database)),
      security_group_ids: securityGroup,
      admin_secret_arn: expr(`one(${address}.master_user_secret[*].secret_arn)`),
    });
    if (d.existing) {
      const address = `data.aws_rds_cluster.${d.id}`;
      const found = lookup(
        "aws_rds_clusters",
        d.id,
        [
          block("filter", [], [attr("name", "db-cluster-id"), attr("values", [d.cluster])]),
          postcondition([`contains(self.cluster_identifiers, ${literal(d.cluster)})`, `${d.setting} is ${JSON.stringify(d.cluster)}: there is no Aurora cluster with this identifier in account ${place.accountId}, region ${place.region}.`]),
        ],
        { cluster_identifiers: [d.cluster] },
        [{ run: `database_${d.id}_not_found`, values: { cluster_identifiers: [] } }],
      );
      const cluster = lookup("aws_rds_cluster", d.id, [attr("cluster_identifier", d.cluster), attr("depends_on", [expr(`data.aws_rds_clusters.${d.id}`)])], {});
      return { lookups: [found, cluster], output: clusterOutput(address, expr(`${address}.vpc_security_group_ids`)) };
    }
    const address = `aws_rds_cluster.${d.id}`;
    const parameterGroup =
      d.parameterGroup === undefined ? undefined : lookup("aws_rds_cluster_parameter_group", d.id, [attr("name", d.parameterGroup.name)], {}, [], d.parameterGroup.setting);
    return {
      lookups: parameterGroup === undefined ? [] : [parameterGroup],
      items: [
        resource("aws_db_subnet_group", d.id, [attr("name", d.cluster), attr("subnet_ids", SUBNET_IDS)]),
        // No rule: each app's own stack adds the one that lets it in.
        resource("aws_security_group", d.id, [attr("name", d.cluster), attr("description", `Aurora cluster ${d.cluster}`), attr("vpc_id", VPC_ID)]),
        resource("aws_rds_cluster", d.id, [
          attr("cluster_identifier", d.cluster),
          attr("engine", "aurora-postgresql"),
          attr("engine_version", d.version),
          attr("database_name", d.database),
          attr("master_username", "postgres"),
          attr("manage_master_user_password", true),
          attr("iam_database_authentication_enabled", true),
          attr("storage_encrypted", true),
          attr("db_subnet_group_name", expr(`aws_db_subnet_group.${d.id}.name`)),
          attr("vpc_security_group_ids", [expr(`aws_security_group.${d.id}.id`)]),
          ...(d.parameterGroup === undefined ? [] : [attr("db_cluster_parameter_group_name", expr(`data.aws_rds_cluster_parameter_group.${d.id}.name`))]),
          attr("backup_retention_period", d.backupDays),
          attr("copy_tags_to_snapshot", true),
          attr("deletion_protection", d.deletionProtection),
          ...(d.finalSnapshot ? [attr("skip_final_snapshot", false), attr("final_snapshot_identifier", `${d.cluster}-final`)] : [attr("skip_final_snapshot", true)]),
        ]),
        resource("aws_rds_cluster_instance", d.id, [
          attr("count", d.instances),
          attr("identifier", expr(`"${d.cluster}-\${count.index + 1}"`)),
          attr("cluster_identifier", expr(`${address}.id`)),
          attr("engine", expr(`${address}.engine`)),
          attr("engine_version", expr(`${address}.engine_version`)),
          attr("instance_class", d.instanceClass),
          // A version that names its minor stays on it; "17" takes each minor AWS moves it to.
          attr("auto_minor_version_upgrade", !d.version.includes(".")),
        ]),
      ],
      output: clusterOutput(address, expr(`[aws_security_group.${d.id}.id]`)),
    };
  });

// ── Buckets ──────────────────────────────────────────────────────────────────

const bucketOutput = (address: string): Record<string, Expr> => refs(address, { arn: "arn", name: "bucket" });

export const buckets = ({ buckets: list }: Stack): Written =>
  write(list, (b: Bucket) => {
    if (b.existing) return { lookups: [lookup("aws_s3_bucket", b.id, [attr("bucket", b.bucket)], {}, [], b.setting)], output: bucketOutput(`data.aws_s3_bucket.${b.id}`) };
    const bucket = attr("bucket", expr(`aws_s3_bucket.${b.id}.id`));
    const items: Item[] = [
      resource("aws_s3_bucket", b.id, [attr("bucket", b.bucket), attr("force_destroy", b.forceDestroy)]),
      resource("aws_s3_bucket_public_access_block", b.id, [
        bucket,
        attr("block_public_acls", true),
        attr("ignore_public_acls", true),
        attr("block_public_policy", !b.publicRead),
        attr("restrict_public_buckets", !b.publicRead),
      ]),
    ];
    if (b.publicRead) {
      const policy: Value = {
        Version: "2012-10-17",
        Statement: [{ Sid: "PublicRead", Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: expr(`"\${aws_s3_bucket.${b.id}.arn}/*"`) }],
      };
      items.push(resource("aws_s3_bucket_policy", b.id, [bucket, attr("policy", { call: "jsonencode", value: policy }), attr("depends_on", [expr(`aws_s3_bucket_public_access_block.${b.id}`)])]));
    }
    if (b.keepDays > 0) {
      items.push(
        resource("aws_s3_bucket_versioning", b.id, [bucket, block("versioning_configuration", [], [attr("status", "Enabled")])]),
        resource("aws_s3_bucket_lifecycle_configuration", b.id, [
          bucket,
          attr("depends_on", [expr(`aws_s3_bucket_versioning.${b.id}`)]),
          block("rule", [], [
            attr("id", "keep-replaced-files"),
            attr("status", "Enabled"),
            block("filter", [], []),
            block("noncurrent_version_expiration", [], [attr("noncurrent_days", b.keepDays)]),
            block("expiration", [], [attr("expired_object_delete_marker", true)]),
          ]),
        ]),
      );
    }
    return { items, output: bucketOutput(`aws_s3_bucket.${b.id}`) };
  });

// ── Queues ───────────────────────────────────────────────────────────────────

const queueOutput = (address: string): Record<string, Expr> => refs(address, { arn: "arn", name: "name", url: "url" });

export const queues = ({ queues: list, place }: Stack): Written =>
  write(list, (q: Queue) => {
    if (q.existing) {
      const found = lookup(
        "aws_sqs_queues",
        q.id,
        [
          attr("queue_name_prefix", q.queue),
          postcondition([`contains([for url in self.queue_urls : basename(url)], ${literal(q.queue)})`, `${q.setting} is ${JSON.stringify(q.queue)}: there is no queue with this name in account ${place.accountId}, region ${place.region}.`]),
        ],
        { queue_urls: [`https://sqs.${place.region}.amazonaws.com/${place.accountId}/${q.queue}`] },
        [{ run: `queue_${q.id}_not_found`, values: { queue_urls: [] } }],
      );
      return { lookups: [found, lookup("aws_sqs_queue", q.id, [attr("name", q.queue), attr("depends_on", [expr(`data.aws_sqs_queues.${q.id}`)])], {})], output: queueOutput(`data.aws_sqs_queue.${q.id}`) };
    }
    const dead = `${q.id}_dead_letter`;
    const fifo = q.fifo ? [attr("fifo_queue", true)] : [];
    const alarm = (name: string, alarmName: string, of: string, description: string, metric: string, threshold: number): Block =>
      resource("aws_cloudwatch_metric_alarm", name, [
        attr("alarm_name", alarmName),
        attr("alarm_description", description),
        attr("namespace", "AWS/SQS"),
        attr("metric_name", metric),
        attr("dimensions", { QueueName: expr(`aws_sqs_queue.${of}.name`) }),
        attr("statistic", "Maximum"),
        attr("period", 60),
        attr("evaluation_periods", 1),
        attr("comparison_operator", "GreaterThanOrEqualToThreshold"),
        attr("threshold", threshold),
        attr("treat_missing_data", "notBreaching"),
        ...(place.alarmTopic === undefined ? [] : [attr("alarm_actions", [TOPIC_ARN]), attr("ok_actions", [TOPIC_ARN])]),
      ]);
    const items: Item[] = [];
    if (q.deadLetter !== undefined) {
      items.push(resource("aws_sqs_queue", dead, [attr("name", q.deadLetter.queue), ...fifo, attr("sqs_managed_sse_enabled", true), attr("message_retention_seconds", DEAD_LETTER_RETENTION_SECONDS)]));
    }
    items.push(
      resource("aws_sqs_queue", q.id, [
        attr("name", q.queue),
        ...fifo,
        attr("sqs_managed_sse_enabled", true),
        attr("visibility_timeout_seconds", q.visibilitySeconds),
        ...(q.deadLetter === undefined
          ? []
          : [attr("redrive_policy", { call: "jsonencode", value: { deadLetterTargetArn: expr(`aws_sqs_queue.${dead}.arn`), maxReceiveCount: q.deadLetter.maxReceiveCount } })]),
      ]),
      alarm(`${q.id}_age`, `${q.queue}-age`, q.id, `The oldest message in ${q.queue} has waited ${q.alarmAgeSeconds} seconds or more.`, "ApproximateAgeOfOldestMessage", q.alarmAgeSeconds),
    );
    if (q.deadLetter !== undefined) {
      items.push(alarm(dead, `${q.deadLetter.queue}-messages`, dead, `A message from ${q.queue} failed ${q.deadLetter.maxReceiveCount} times and waits in ${q.deadLetter.queue}.`, "ApproximateNumberOfMessagesVisible", 1));
    }
    return {
      items,
      output: {
        ...queueOutput(`aws_sqs_queue.${q.id}`),
        ...(q.deadLetter === undefined ? {} : { dead_letter_arn: expr(`aws_sqs_queue.${dead}.arn`), dead_letter_url: expr(`aws_sqs_queue.${dead}.url`) }),
      },
    };
  });
