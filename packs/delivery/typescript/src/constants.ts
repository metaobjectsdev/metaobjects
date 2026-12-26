// The delivery pack's vocabulary names, one constant each (metamodel/delivery.json is the
// definition; these are the spellings code compares against).

export const DELIVERY_PROVIDER_ID = "metaobjects-delivery";

/** Where things may run, in the company's own words: a jurisdiction holds regions, a region zones. */
export const TYPE_LOCATION = "location";
export const LOCATION_SUBTYPE_JURISDICTION = "jurisdiction";
export const LOCATION_SUBTYPE_REGION = "region";
export const LOCATION_SUBTYPE_ZONE = "zone";
export const LOCATION_ATTR_COUNTRIES = "countries";
/** An ISO 3166-1 alpha-2 country code: two upper-case letters. */
export const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;

/** The one kind of environment. */
export const TYPE_ENVIRONMENT = "environment";
export const ENVIRONMENT_SUBTYPE_STAGE = "stage";
export const ENVIRONMENT_ATTR_OWNER = "owner";
export const ENVIRONMENT_ATTR_PURPOSE = "purpose";
export const ENVIRONMENT_ATTR_LIFESPAN = "lifespan";
export const PURPOSES = ["production", "staging", "test", "development"] as const;
export type Purpose = (typeof PURPOSES)[number];
export const LIFESPANS = ["standing", "ephemeral"] as const;
export type Lifespan = (typeof LIFESPANS)[number];

export const TYPE_BUILD = "build";
export const BUILD_SUBTYPE_DOCKERFILE = "dockerfile";
export const BUILD_SUBTYPE_COMMAND = "command";
export const BUILD_SUBTYPE_STATIC = "static";
export const BUILD_ATTR_WATCH_INCLUDE = "watchInclude";
export const BUILD_ATTR_WATCH_EXCLUDE = "watchExclude";
export const BUILD_ATTR_PATH = "path";
export const BUILD_ATTR_CONTEXT = "context";
export const BUILD_ATTR_COMMAND = "command";
export const BUILD_ATTR_DIRECTORY = "directory";

export const TYPE_RUNTIME = "runtime";
export const RUNTIME_SUBTYPE_PROCESS = "process";
export const RUNTIME_ATTR_COMMAND = "command";
export const RUNTIME_ATTR_PORT = "port";
export const RUNTIME_ATTR_HEALTH_PATH = "healthPath";
export const RUNTIME_ATTR_HEALTH_COMMAND = "healthCommand";
export const RUNTIME_ATTR_HEALTH_TIMEOUT_SECONDS = "healthTimeoutSeconds";
export const RUNTIME_ATTR_DRAIN_SECONDS = "drainSeconds";
export const RUNTIME_ATTR_RESTART = "restart";
/** True: the pause command holds this process until resume. */
export const RUNTIME_ATTR_PAUSABLE = "pausable";
export const RESTART_ALWAYS = "always";
export const RESTART_ON_FAILURE = "onFailure";
export const RESTART_NEVER = "never";

/** deployment.system and deployment.app; a platform pack may still register `deployment.<platform>`. */
export const TYPE_DEPLOYMENT = "deployment";
export const DEPLOYMENT_SUBTYPE_BASE = "base";
export const DEPLOYMENT_SUBTYPE_SYSTEM = "system";
export const DEPLOYMENT_SUBTYPE_APP = "app";
export const DEPLOYMENT_ATTR_SYSTEM = "system";
export const DEPLOYMENT_ATTR_APP = "app";
export const DEPLOYMENT_ATTR_ENVIRONMENT = "environment";
export const DEPLOYMENT_ATTR_LOCATIONS = "locations";
export const DEPLOYMENT_ATTR_MODE = "mode";
export const MODES = ["activeActive", "activePassive"] as const;
export type Mode = (typeof MODES)[number];

/** How a resource's copies in more than one region relate. */
export const TYPE_PROVISION = "provision";
export const PROVISION_SUBTYPE_RESOURCE = "resource";
export const PROVISION_ATTR_RESOURCE = "resource";
export const PROVISION_ATTR_ENVIRONMENT = "environment";
export const PROVISION_ATTR_LOCATIONS = "locations";
export const PROVISION_ATTR_REPLICATION = "replication";
export const PROVISION_ATTR_CONSISTENCY = "consistency";
export const PROVISION_ATTR_WITNESS = "witness";
export const REPLICATION_NONE = "none";
export const REPLICATION_STANDBY = "standby";
export const REPLICATION_MULTI_WRITER = "multiWriter";
export const CONSISTENCY_STRONG = "strong";
export const MODE_ACTIVE_ACTIVE = "activeActive";
export const MODE_ACTIVE_PASSIVE = "activePassive";
export const REPLICATIONS = [REPLICATION_NONE, REPLICATION_STANDBY, REPLICATION_MULTI_WRITER] as const;
export type Replication = (typeof REPLICATIONS)[number];
export const CONSISTENCIES = ["strong", "eventual"] as const;
export type Consistency = (typeof CONSISTENCIES)[number];

export const TYPE_VALUE = "value";
export const VALUE_SUBTYPE_LITERAL = "literal";
export const VALUE_SUBTYPE_REF = "ref";
export const VALUE_ATTR_SETTING = "setting";
export const VALUE_ATTR_LITERAL = "literal";
export const VALUE_ATTR_PRODUCED_BY = "producedBy";
export const VALUE_ATTR_OUTPUT = "output";
export const VALUE_ATTR_PATH = "path";
export const VALUE_OUTPUTS = ["url", "host", "port", "user", "password", "privateUrl", "publicUrl"] as const;
export type ValueOutput = (typeof VALUE_OUTPUTS)[number];
export const OUTPUT_URL = "url";
export const OUTPUT_HOST = "host";
export const OUTPUT_PORT = "port";
export const OUTPUT_PRIVATE_URL = "privateUrl";
export const OUTPUT_PUBLIC_URL = "publicUrl";

/** Raised when a reference of this pack names nothing, or the wrong kind of node: a deployment's @system, @app, @environment or @locations, a provision's @resource, @environment or @locations, an environment's @owner, or a value.ref's @producedBy. */
export const ERR_DELIVERY_UNRESOLVED_REF = "ERR_DELIVERY_UNRESOLVED_REF";

/** Raised when a deployment holds two values for one @setting. */
export const ERR_DELIVERY_DUPLICATE_SETTING = "ERR_DELIVERY_DUPLICATE_SETTING";

/** Raised when two platform deployments (`deployment.<platform>`) target the same (@app, @environment). */
export const ERR_DELIVERY_DUPLICATE_DEPLOYMENT = "ERR_DELIVERY_DUPLICATE_DEPLOYMENT";

/** Raised when a value.ref asks its producer for an output it does not have: `@path` on an output that is not a URL, or an app asked for its url, user or password, or for its port with none declared. */
export const ERR_DELIVERY_UNSUPPORTED_OUTPUT = "ERR_DELIVERY_UNSUPPORTED_OUTPUT";

/** Raised when a runtime.process declares both `@healthPath` and `@healthCommand`. */
export const ERR_DELIVERY_HEALTH_CONFLICT = "ERR_DELIVERY_HEALTH_CONFLICT";

// The placement rules (`meta verify`, ADR-0070 rules P1 to P6, P9 and P11). Each is a model
// rule: the loader never raises them.

/** P1: a deployment over more than one region states `@mode`. */
export const ERR_DEPLOYMENT_MODE_UNDECLARED = "ERR_DEPLOYMENT_MODE_UNDECLARED";
/** P2: one app is deployed at most once per region per environment. */
export const ERR_DEPLOYMENT_OVERLAP = "ERR_DEPLOYMENT_OVERLAP";
/** P4: a resource used from more than one region has a provision that states `@replication`. */
export const ERR_REPLICATION_UNDECLARED = "ERR_REPLICATION_UNDECLARED";
/** P5: `multiWriter` states `@consistency`. */
export const ERR_CONSISTENCY_UNDECLARED = "ERR_CONSISTENCY_UNDECLARED";
/** P6: a deployment binds to at most one provision of each resource it uses. */
export const ERR_PROVISION_AMBIGUOUS = "ERR_PROVISION_AMBIGUOUS";
/** P9: an app-level deployment does not make a job active-active. */
export const ERR_JOB_ACTIVE_ACTIVE = "ERR_JOB_ACTIVE_ACTIVE";
/** P11: strong multi-writer agreement has at least three separate sites, counted from the copies; the witness adds one only when it is separate. */
export const ERR_STRONG_QUORUM = "ERR_STRONG_QUORUM";
/** A witness is only for `multiWriter` with `strong` consistency. */
export const ERR_WITNESS_WITHOUT_STRONG = "ERR_WITNESS_WITHOUT_STRONG";
/** A witness of a provision over several regions sits in a region that holds no copy. */
export const ERR_WITNESS_NOT_SEPARATE = "ERR_WITNESS_NOT_SEPARATE";

// The residency rules and the estate's advisories (`meta verify`, ADR-0070 rules P7, P8 and
// P10, and round 3's ruling that jurisdictions share no country). Model rules, like placement.

/** Two jurisdictions list the same country. Containment between jurisdictions is not settled in 1.4.0, so the meaning stays free. */
export const ERR_JURISDICTIONS_SHARE_COUNTRY = "ERR_JURISDICTIONS_SHARE_COUNTRY";
/** P7: every copy of a confined resource's provision, its witness included, is in one jurisdiction. */
export const ERR_RESIDENCY_SPLIT = "ERR_RESIDENCY_SPLIT";
/** P8: a deployment bound to a confined provision runs inside that provision's jurisdiction. */
export const ERR_RESIDENCY_REACHED_FROM_OUTSIDE = "ERR_RESIDENCY_REACHED_FROM_OUTSIDE";
/** A resource reached only through held tokens has no provision in an environment where both its owner and a holder are deployed. */
export const ERR_TOKEN_RESOURCE_UNPROVISIONED = "ERR_TOKEN_RESOURCE_UNPROVISIONED";
/** P10 (advice): an active-active app writes to a standby provision, so writes from the other sites cross regions to the writer. */
export const WARN_ACTIVE_ACTIVE_SINGLE_WRITER = "WARN_ACTIVE_ACTIVE_SINGLE_WRITER";
/** Advice: a written provision.resource no deployment binds to. */
export const WARN_PROVISION_UNUSED = "WARN_PROVISION_UNUSED";
/** Advice: a deployment in one region states @mode, which only says something over several. */
export const WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS = "WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS";
/** Advice: a deployed app calls an API whose provider the model deploys nowhere (adopted), and its grant names no credential. */
export const WARN_ADOPTED_KEY_UNNAMED = "WARN_ADOPTED_KEY_UNNAMED";

/** The grant @access values that write: owner, readWrite, write, manage (objectStore, search) and publish (queue, stream). */
export const WRITE_ACCESSES: readonly string[] = ["owner", "readWrite", "write", "manage", "publish"];

/** The grant @access a queue or stream consumer holds: it reads in a consumer group of its own. */
export const GRANT_ACCESS_CONSUME = "consume";

/** The names contract (names.ts) would give two things one name. */
export const ERR_NAMES_CLASH = "ERR_NAMES_CLASH";

/** The output name of a variable the settings give an app (`environments.<Env>.variables`): it is about the app itself. */
export const OUTPUT_VARIABLE = "variable";
/** The output of a volume: where the app finds its files. The names contract carries no value, since each target sets the path. */
export const OUTPUT_PATH = "path";

// Volumes (volumes.ts, ADR-0070 Amendment 10): settings on a `resource.volume`.

/** The path inside each container that mounts the volume. Absent: {@link DEFAULT_MOUNT_ROOT} and the volume's name. */
export const SETTING_MOUNT_PATH = "mountPath";
/** With `provision: "existing"`, on a target that is a host: the directory that already holds the files. Read by the packs that run on one. */
export const SETTING_HOST_PATH = "hostPath";
/** Where volumes are mounted unless `mountPath` says otherwise. */
export const DEFAULT_MOUNT_ROOT = "/mnt";

/** What a platform pack puts in a deployed app's environment so that it can say which release is running. */
export const RELEASE_VARIABLES = [
  "RELEASE_PROJECT",
  "RELEASE_APP",
  "RELEASE_ENVIRONMENT",
  "RELEASE_VERSION",
  "RELEASE_COMMIT",
  "RELEASE_REPOSITORY",
  "RELEASE_DEPLOY_COMMIT",
] as const;

/** What a deploy script records beside {@link RELEASE_VARIABLES}: the settings can give an app none of these either. */
export const RECORDED_VARIABLES = ["RELEASE_CREATED", "RELEASE_MODEL", "RELEASE_DEPLOYMENT", "RELEASE_DEPLOYED"] as const;

/** How the address list says a called API's provider is reached. */
export const ADDRESS_ADOPTED = "adopted";
export const ADDRESS_BORROWED = "borrowed";
/** The model deploys the provider in this environment, and the nearest-copy rule picked the copy the call reaches. */
export const ADDRESS_RESOLVED = "resolved";
export const ADDRESS_KINDS = [ADDRESS_ADOPTED, ADDRESS_BORROWED, ADDRESS_RESOLVED] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];

/** How the nearest-copy rule (round 2 call 6, adopted) picked a copy: the copy in the same
 *  region, else those in the same jurisdiction, else the only one; when several remain, each. */
export const NEAREST_COPY_RULES = ["sameRegion", "sameJurisdiction", "only", "several"] as const;
export type NearestCopyRule = (typeof NEAREST_COPY_RULES)[number];

/** The outputs that are URLs, the only ones a value.ref `@path` may extend. */
export const URL_OUTPUTS: readonly ValueOutput[] = [OUTPUT_URL, OUTPUT_PRIVATE_URL, OUTPUT_PUBLIC_URL];
/** The outputs an app produces: its addresses. A resource produces every output its engine has. */
export const APP_OUTPUTS: readonly ValueOutput[] = [OUTPUT_HOST, OUTPUT_PORT, OUTPUT_PRIVATE_URL, OUTPUT_PUBLIC_URL];
/** The app outputs that need a runtime.process `@port`. */
export const PORT_OUTPUTS: readonly ValueOutput[] = [OUTPUT_PORT, OUTPUT_PRIVATE_URL];

// The settings rules (`meta verify`, ADR-0070; round 2 design section 4.3, round 3 section 6.2
// faults 6 and 7). Each reads the model and the project's settings file, and runs only when the
// project has one. The address rule (ERR_ADDRESS_UNSET), which reads the residency rules' address
// list, is not built yet.

/** A settings key names no node of the model: an environment, app, provision, resource, system, API, location or jurisdiction. */
export const ERR_SETTING_NAMES_NOTHING = "ERR_SETTING_NAMES_NOTHING";
/** A location a deployment or provision names matches no placement rule for its environment and system, or names a zone its target does not have. */
export const ERR_LOCATION_UNPLACED = "ERR_LOCATION_UNPLACED";
/** The narrowest placement rules matching a location name different targets. */
export const ERR_PLACEMENT_AMBIGUOUS = "ERR_PLACEMENT_AMBIGUOUS";
/** Two regions of one deployment or provision are placed on one target, so they are one failure domain. */
export const ERR_REGIONS_SHARE_TARGET = "ERR_REGIONS_SHARE_TARGET";
/** A target's country is not one of its location's jurisdiction's countries (`any` only for development and test). */
export const ERR_TARGET_OUTSIDE_JURISDICTION = "ERR_TARGET_OUTSIDE_JURISDICTION";
/** A kind of resource used on a platform has no product. */
export const ERR_PRODUCT_UNSET = "ERR_PRODUCT_UNSET";
/** A resource's product cannot do what its provision asks. */
export const ERR_PRODUCT_CANNOT = "ERR_PRODUCT_CANNOT";
/** A resource's product does not speak the protocol a binding of an API it carries pins. */
export const ERR_PRODUCT_PROTOCOL_MISMATCH = "ERR_PRODUCT_PROTOCOL_MISMATCH";
/** A platform in use has no store for generated credentials, or the model adopts a key and no store for adopted keys is named. */
export const ERR_SECRET_STORE_UNSET = "ERR_SECRET_STORE_UNSET";
/** A settings file writes a plain value for a secret variable (a secret contract variable or an `@secret` field of an `object.settings`). */
export const ERR_SECRET_VALUE_IN_SETTINGS = "ERR_SECRET_VALUE_IN_SETTINGS";
/** A value in `environments.<Env>.settings` (or an override in `environments.<Env>.variables`) fails its setting field's type or validators, or a volume's `mountPath` cannot be used. */
export const ERR_SETTING_INVALID_VALUE = "ERR_SETTING_INVALID_VALUE";
/** A `@required` setting with no `@default` has no value in an environment where an app naming its group is deployed. */
export const ERR_SETTING_REQUIRED = "ERR_SETTING_REQUIRED";
/** Apps that share one copy of a volume with no product are placed on two targets, whose disks are apart. */
export const ERR_VOLUME_SPLIT = "ERR_VOLUME_SPLIT";
/** Advisory: a deployment or provision names a zone and its target has no zones, so it runs in the region. */
export const WARN_TARGET_NO_ZONES = "WARN_TARGET_NO_ZONES";
/** Advisory: a resource's product gives something up to offer what it offers. */
export const WARN_PRODUCT_LIMITATION = "WARN_PRODUCT_LIMITATION";
/** A production app runs an image by a tag, which can be moved to another image, and not by its digest. */
export const WARN_IMAGE_NOT_PINNED = "WARN_IMAGE_NOT_PINNED";
/** Advisory: a key in `.metaobjects/settings.json` is read by no installed generator. */
export const WARN_SETTING_UNREAD = "WARN_SETTING_UNREAD";

// Provisioning SQL (provisioning.ts; round 2 design slice 6, part 1).

/** A grant.rdb @access value: owns the schemas (the role migrations run as). */
export const RDB_ACCESS_OWNER = "owner";
/** A grant.rdb @access value: reads and writes rows. */
export const RDB_ACCESS_READ_WRITE = "readWrite";
/** A grant.rdb @access value: reads rows. */
export const RDB_ACCESS_READ = "read";
/** The first PostgreSQL major with the MAINTAIN privilege, which grant.rdb `maintain: true` becomes. */
export const POSTGRES_MAINTAIN_SINCE = 17;
/** The longest identifier PostgreSQL keeps (NAMEDATALEN - 1); a longer one is cut. */
export const POSTGRES_NAME_MAX_BYTES = 63;
/** A database, or one of its schemas, has two owner grants. */
export const ERR_PROVISION_OWNER_AMBIGUOUS = "ERR_PROVISION_OWNER_AMBIGUOUS";
/** A role, database or schema name is longer than PostgreSQL keeps. */
export const ERR_PROVISION_NAME_TOO_LONG = "ERR_PROVISION_NAME_TOO_LONG";
