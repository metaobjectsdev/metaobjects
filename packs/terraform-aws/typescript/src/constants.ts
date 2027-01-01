import { DELIVERY_SETTINGS_KEYS } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE, type SettingsKeys } from "@metaobjectsdev/sdk";

// The settings this pack reads and the AWS spellings it writes, one constant each. The pack
// registers no vocabulary: the model is the delivery pack's.

export const TERRAFORM_AWS_PROVIDER_ID = "metaobjects-terraform-aws";
export const TERRAFORM_AWS_PACKAGE = "@metaobjectsdev/pack-terraform-aws";

/** A target runs on AWS through this pack when its platform's `emitter` is this. */
export const TERRAFORM_EMITTER = "terraform";

/** The settings file, relative to the project root: the generator declares it as an input. */
export const SETTINGS_INPUT = `${DEFAULT_METAOBJECTS_DIR}/${SETTINGS_FILE}`;

/** The versions the generated files are written against and checked with. */
export const TERRAFORM_VERSION = "1.17.3";
export const AWS_PROVIDER_VERSION = "6.75.0";

/** `targets.<name>` keys: where the target is, and what the stacks look up there. */
export const TARGET_REGION = "region";
export const TARGET_ACCOUNT_ID = "accountId";
export const TARGET_VPC = "vpc";
export const TARGET_SUBNETS = "subnets";
export const TARGET_LOAD_BALANCER = "loadBalancer";
export const TARGET_STATE_BUCKET = "stateBucket";
export const TARGET_STATE_REGION = "stateRegion";
export const TARGET_STATE_KEY_PREFIX = "stateKeyPrefix";
export const TARGET_DEPLOY_ROLE = "deployRole";
export const TARGET_ALARM_TOPIC = "alarmTopic";

/** Resource settings of this pack; `product`, `version`, `name`, `provision` and `backupDays` are shared ones. */
export const SETTING_PRODUCT = "product";
export const SETTING_VERSION = "version";
export const SETTING_CLUSTER = "cluster";
export const SETTING_INSTANCE_CLASS = "instanceClass";
export const SETTING_INSTANCES = "instances";
export const SETTING_PARAMETER_GROUP = "parameterGroup";
export const SETTING_DELETION_PROTECTION = "deletionProtection";
export const SETTING_VISIBILITY_TIMEOUT = "visibilityTimeoutSeconds";
export const SETTING_MAX_RECEIVE_COUNT = "maxReceiveCount";
export const SETTING_ALARM_AGE = "alarmAgeSeconds";
/** App setting: the longest one message may take. A queue hides a message for longer than this. */
export const SETTING_TIMEOUT = "timeoutSeconds";

export const PRODUCT_AURORA_POSTGRESQL = "aurora-postgresql";
export const PRODUCT_S3 = "s3";
export const PRODUCT_SQS = "sqs";

/** A target key or a setting that is missing, or that AWS would refuse. */
export const ERR_TERRAFORM_SETTING = "ERR_TERRAFORM_SETTING";
/** Two things would be one directory, one Terraform address or one AWS name. */
export const ERR_TERRAFORM_NAME_CLASH = "ERR_TERRAFORM_NAME_CLASH";

/** A job's timeout when no `timeoutSeconds` is set. */
export const DEFAULT_TIMEOUT_SECONDS = 30;
/** AWS's advice for a queue a function reads: hide a message for six times the function's timeout. */
export const VISIBILITY_FACTOR = 6;
/** SQS's own default and limit for the visibility timeout. */
export const DEFAULT_VISIBILITY_SECONDS = 30;
export const MAX_VISIBILITY_SECONDS = 43_200;
export const DEFAULT_MAX_RECEIVE_COUNT = 5;
/** SQS's limit, so a failed message waits as long as it can for a person. */
export const DEAD_LETTER_RETENTION_SECONDS = 1_209_600;
export const MIN_ALARM_AGE_SECONDS = 300;
/** Aurora keeps automatic backups for 1 to 35 days, and cannot turn them off. */
export const MIN_BACKUP_DAYS = 1;
export const MAX_BACKUP_DAYS = 35;

/** The files of one stack's directory. */
export const FILE_VERSIONS = "versions.tf";
export const FILE_LOOKUPS = "lookups.tf";
export const FILE_DATABASES = "databases.tf";
export const FILE_BUCKETS = "buckets.tf";
export const FILE_QUEUES = "queues.tf";
export const FILE_OUTPUTS = "outputs.tf";
export const FILE_TEST = "tests/plan.tftest.hcl";
/** Per platform, beside the environments. */
export const FILE_UNEXPRESSED = "unexpressed.md";
/** The stack of what a system's apps share. Each app's own stack will be `apps/<app>` beside it. */
export const SHARED_STACK = "shared";

/** Settings keys this pack reads, declared once for `meta verify` (`Generator.settingsKeys`). */
export const TERRAFORM_AWS_SETTINGS_KEYS: SettingsKeys = {
  emitter: TERRAFORM_EMITTER,
  target: [
    TARGET_REGION,
    TARGET_ACCOUNT_ID,
    TARGET_VPC,
    TARGET_SUBNETS,
    TARGET_LOAD_BALANCER,
    TARGET_STATE_BUCKET,
    TARGET_STATE_REGION,
    TARGET_STATE_KEY_PREFIX,
    TARGET_DEPLOY_ROLE,
    TARGET_ALARM_TOPIC,
  ],
  app: [...(DELIVERY_SETTINGS_KEYS.app ?? []), SETTING_TIMEOUT],
  resource: [
    ...(DELIVERY_SETTINGS_KEYS.resource ?? []),
    SETTING_CLUSTER,
    SETTING_INSTANCE_CLASS,
    SETTING_INSTANCES,
    SETTING_PARAMETER_GROUP,
    SETTING_DELETION_PROTECTION,
    SETTING_VISIBILITY_TIMEOUT,
    SETTING_MAX_RECEIVE_COUNT,
    SETTING_ALARM_AGE,
  ],
};
