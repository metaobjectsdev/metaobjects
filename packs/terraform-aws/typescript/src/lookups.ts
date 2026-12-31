/**
 * What a stack looks up and never makes: the network, the load balancer, the state bucket, the
 * deploy role, the alarm topic. Each lookup that finds nothing stops the plan and names its setting.
 *
 * Where AWS can list, the lookup is a list with a postcondition, so the message is ours and a
 * mocked test can prove it. A bucket, a topic and a parameter group can only be read by name, and
 * then the message is AWS's; the setting stands in a comment on the block's first line, which
 * Terraform prints with the error.
 */
import { TARGET_ACCOUNT_ID, TARGET_ALARM_TOPIC, TARGET_DEPLOY_ROLE, TARGET_LOAD_BALANCER, TARGET_STATE_BUCKET, TARGET_STATE_REGION, TARGET_SUBNETS, TARGET_VPC } from "./constants.js";
import { attr, block, expr, quoted, type Block, type Expr, type Item, type Value } from "./hcl.js";
import type { Place, Stack } from "./plan.js";

/** One data source, with what a mocked test makes it return. */
export interface Lookup {
  /** `aws_vpcs.network`: its type and name. */
  readonly address: string;
  readonly block: Block;
  /** What it returns when the thing is there. */
  readonly found: Readonly<Record<string, Value>>;
  /** What it returns when the thing is not there or is the wrong one: each gives a failing run. */
  readonly refused: readonly { readonly run: string; readonly values: Readonly<Record<string, Value>> }[];
}

export const VPC_ID = expr("local.vpc_id");
export const SUBNET_IDS = expr("data.aws_subnets.network.ids");
export const TOPIC_ARN = expr("data.aws_sns_topic.alarms.arn");

const MOCK_VPC = "vpc-0123456789abcdef0";
const MOCK_SUBNETS = ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"];

export const literal = (text: string): string => quoted(text);
export const postcondition = (...checks: readonly (readonly [condition: string, message: string])[]): Block =>
  block("lifecycle", [], checks.map(([condition, message]) => block("postcondition", [], [attr("condition", expr(condition)), attr("error_message", message)])));

export function lookup(type: string, name: string, body: readonly Item[], found: Lookup["found"], refused: Lookup["refused"] = [], note?: string): Lookup {
  return { address: `${type}.${name}`, block: block("data", [type, name], body, note), found, refused };
}

const filter = (name: string, values: Value): Block => block("filter", [], [attr("name", name), attr("values", values)]);
const setting = (place: Place, key: string): string => `targets.${place.target}.${key}`;

/** The lookups of the place itself, the same in every stack on one target. */
export function placeLookups(stack: Stack): Lookup[] {
  const { place } = stack;
  const where = `in account ${place.accountId}, region ${place.region}`;
  const { vpc, subnets } = place;
  const vpcText = "id" in vpc ? vpc.id : vpc.name;
  const vpcId = "id" in vpc ? vpc.id : MOCK_VPC;
  const out: Lookup[] = [
    lookup(
      "aws_vpcs",
      "network",
      [
        filter("id" in vpc ? "vpc-id" : "tag:Name", [vpcText]),
        postcondition(["length(self.ids) == 1", `${setting(place, TARGET_VPC)} is ${JSON.stringify(vpcText)}: there must be exactly one VPC with this ${"id" in vpc ? "id" : "Name tag"} ${where}.`]),
      ],
      { ids: [vpcId] },
      [{ run: "vpc_not_found", values: { ids: [] } }],
    ),
  ];

  // An Aurora cluster needs subnets in two zones or more.
  const least = stack.databases.some((d) => !d.existing) ? 2 : 1;
  const inVpc = `in the VPC of ${setting(place, TARGET_VPC)}`;
  const [by, wants, message, there] =
    "ids" in subnets
      ? [filter("subnet-id", subnets.ids), `length(self.ids) == ${subnets.ids.length}`, `${setting(place, TARGET_SUBNETS)} lists ${subnets.ids.join(", ")}: each must be a subnet ${inVpc}, ${where}.`, subnets.ids]
      : [filter(`tag:${subnets.tag}`, [subnets.value]), `length(self.ids) >= ${least}`, `${setting(place, TARGET_SUBNETS)} is ${JSON.stringify(`${subnets.tag}=${subnets.value}`)}: ${least === 1 ? "at least one subnet" : "at least two subnets"} ${inVpc} must have this tag, ${where}.`, MOCK_SUBNETS];
  out.push(
    lookup("aws_subnets", "network", [filter("vpc-id", [VPC_ID]), by, postcondition([wants, message])], { ids: there }, [
      { run: "subnets_not_found", values: { ids: there.slice(0, ("ids" in subnets ? there.length : least) - 1) } },
    ]),
  );

  const lbArn = `arn:aws:elasticloadbalancing:${place.region}:${place.accountId}:loadbalancer/app/${place.loadBalancer}/0123456789abcdef`;
  const lbText = `${setting(place, TARGET_LOAD_BALANCER)} is ${JSON.stringify(place.loadBalancer)}`;
  const isLb = `strcontains(arn, ${literal(`:loadbalancer/app/${place.loadBalancer}/`)})`;
  out.push(
    lookup("aws_lbs", "all", [postcondition([`length([for arn in self.arns : arn if ${isLb}]) == 1`, `${lbText}: there is no application load balancer with this name ${where}.`])], { arns: [lbArn] }, [
      { run: "load_balancer_not_found", values: { arns: [] } },
    ]),
    lookup(
      "aws_lb",
      "main",
      [attr("arn", expr(`one([for arn in data.aws_lbs.all.arns : arn if ${isLb}])`)), postcondition(["self.vpc_id == local.vpc_id", `${lbText}: this load balancer is not ${inVpc}.`])],
      { vpc_id: vpcId },
      [{ run: "load_balancer_in_another_vpc", values: { vpc_id: "vpc-0fedcba9876543210" } }],
    ),
    lookup(
      "aws_iam_roles",
      "deploy",
      [
        attr("name_regex", `^${place.deployRole.replace(/[.+]/g, "\\$&")}$`),
        postcondition(["length(self.arns) == 1", `${setting(place, TARGET_DEPLOY_ROLE)} is ${JSON.stringify(place.deployRole)}: there is no IAM role with this name in account ${place.accountId}.`]),
      ],
      { arns: [`arn:aws:iam::${place.accountId}:role/${place.deployRole}`] },
      [{ run: "deploy_role_not_found", values: { arns: [] } }],
    ),
    lookup(
      "aws_s3_bucket",
      "state",
      [
        attr("bucket", place.stateBucket),
        postcondition([`self.bucket_region == ${literal(place.stateRegion)}`, `${setting(place, TARGET_STATE_BUCKET)} is ${JSON.stringify(place.stateBucket)}: this bucket is not in ${place.stateRegion}. Set ${setting(place, TARGET_STATE_REGION)} to its region.`]),
      ],
      { bucket_region: place.stateRegion, arn: `arn:aws:s3:::${place.stateBucket}` },
      [{ run: "state_bucket_in_another_region", values: { bucket_region: "elsewhere" } }],
      setting(place, TARGET_STATE_BUCKET),
    ),
  );
  if (place.alarmTopic !== undefined) {
    out.push(lookup("aws_sns_topic", "alarms", [attr("name", place.alarmTopic)], { arn: `arn:aws:sns:${place.region}:${place.accountId}:${place.alarmTopic}` }, [], setting(place, TARGET_ALARM_TOPIC)));
  }
  return out;
}

/** What the place's lookups give the stacks beside this one. */
export function lookupOutputs(place: Place): Readonly<Record<string, Expr>> {
  return {
    vpc_id: VPC_ID,
    subnet_ids: SUBNET_IDS,
    load_balancer_arn: expr("data.aws_lb.main.arn"),
    deploy_role_arn: expr("one(data.aws_iam_roles.deploy.arns)"),
    state_bucket_arn: expr("data.aws_s3_bucket.state.arn"),
    ...(place.alarmTopic !== undefined ? { alarm_topic_arn: TOPIC_ARN } : {}),
  };
}

export const accountNote = (place: Place): string => setting(place, TARGET_ACCOUNT_ID);
export const stateNote = (place: Place): string => setting(place, TARGET_STATE_BUCKET);
