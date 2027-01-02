// @metaobjectsdev/pack-delivery: where systems and apps run (ADR-0069 independent pack,
// ADR-0070 estate vocabulary). The vocabulary is metamodel/delivery.json: locations
// (jurisdiction, region, zone), environment.stage, deployment.system and deployment.app,
// provision.resource, and the per-app build.* and runtime.process. Its references to
// organizations, systems, apps, resources, environments and locations are declared with
// the reference facet, so the loader resolves them; this module checks what the data
// cannot say: country codes, and a platform deployment's @app and uniqueness. The
// placement rules (placement.ts), the residency rules (residency.ts) and the settings rules
// (settings-rules.ts) over the whole estate are model rules `meta verify` runs; names.ts
// writes the names contract (names.json) and the address list (addresses.md) from the model;
// provisioning.ts writes each relational database's roles and grants as PostgreSQL.
//
// A platform pack may still register a `deployment.<platform>` subtype (`extendsBase:
// true`) that declares its own platform attributes, and passes `validateDeployment` as
// its validator; ADR-0070 retires those subtypes in favour of deployment.system and
// deployment.app with the platform as a setting.

import {
  SYSTEMS_CORE_PROVIDER_ID,
  TYPE_APP,
  TYPE_RESOURCE,
  applyProviderDefinition,
  topLevelNodeOf,
  type MetaData,
  type MetaDataTypeProvider,
  type NodeValidator,
  type TypeRegistry,
  type ValidationContext,
} from "@metaobjectsdev/metadata";
import { checkRefs, packTypeMaps, refList, resolveIn } from "./refs.js";
// The vocabulary is embedded, not imported from ../../metamodel/delivery.json: a packed or
// bundled install has no file outside the package to reach (scripts/embed-definition.ts
// rewrites this copy from the JSON, which stays the source; test/definition.test.ts holds it).
import { DELIVERY_DEFINITION } from "./delivery-definition.embedded.js";
import { placementRule } from "./placement.js";
import { residencyRule } from "./residency.js";
import { namesRule } from "./names.js";
import { settingsRule } from "./settings-rules.js";
import { readProcesses } from "./readers.js";
import {
  APP_OUTPUTS,
  DELIVERY_PROVIDER_ID,
  DEPLOYMENT_ATTR_APP,
  DEPLOYMENT_ATTR_ENVIRONMENT,
  ERR_DELIVERY_DUPLICATE_DEPLOYMENT,
  ERR_DELIVERY_DUPLICATE_SETTING,
  ERR_DELIVERY_HEALTH_CONFLICT,
  ERR_DELIVERY_UNRESOLVED_REF,
  ERR_DELIVERY_UNSUPPORTED_OUTPUT,
  COUNTRY_CODE_PATTERN,
  DEPLOYMENT_SUBTYPE_APP,
  DEPLOYMENT_SUBTYPE_BASE,
  DEPLOYMENT_SUBTYPE_SYSTEM,
  LOCATION_ATTR_COUNTRIES,
  LOCATION_SUBTYPE_JURISDICTION,
  PORT_OUTPUTS,
  RUNTIME_ATTR_HEALTH_COMMAND,
  RUNTIME_ATTR_HEALTH_PATH,
  RUNTIME_SUBTYPE_PROCESS,
  TYPE_DEPLOYMENT,
  TYPE_ENVIRONMENT,
  TYPE_LOCATION,
  TYPE_RUNTIME,
  TYPE_VALUE,
  URL_OUTPUTS,
  VALUE_ATTR_OUTPUT,
  VALUE_ATTR_PATH,
  VALUE_ATTR_PRODUCED_BY,
  VALUE_ATTR_SETTING,
  VALUE_SUBTYPE_REF,
  type ValueOutput,
} from "./constants.js";

export * from "./constants.js";
export { MetaPackNode, checkRefs, packTypeMaps, refList, resolveIn } from "./refs.js";
export { readBuild, readProcesses, type Build, type Process } from "./readers.js";
export {
  appGrants,
  derivedProvisions,
  grantResource,
  heldTokens,
  nodeAddress,
  placementFindings,
  placementRule,
  regionOf,
  roleOf,
  rolesHeldBy,
  stringAttr,
  usesOf,
  type AppGrant,
  type DerivedProvision,
  type Provision,
} from "./placement.js";
export {
  addressList,
  providers,
  residencyFindings,
  residencyRule,
  type AddressEntry,
  type HandedAddressEntry,
  type ResolvedAddressEntry,
} from "./residency.js";
export {
  DELIVERY_SETTINGS_KEYS,
  envRef,
  estateTargets,
  settingsFindings,
  settingsRule,
  type AppOnTarget,
  type EstateTargets,
  type ResourceOnTarget,
} from "./settings-rules.js";
export {
  AppSettingsError,
  appVariables,
  isExistingResource,
  publicHosts,
  publicPaths,
  resourcePhysicalName,
  type AppVariablesOptions,
} from "./app-settings.js";
export { VolumeMountError, mountPathSetting, volumeMounts, type MountedAt, type VolumeMount } from "./volumes.js";
export { credentialKey, credentialSetting, derivedCredentialKey, grantCredential, grantOwnCredential, roleCredential } from "./credentials.js";
export { readCron, type Cron } from "@metaobjectsdev/metadata";
export {
  NamesError,
  PRODUCT_SQLITE,
  addressesMarkdown,
  adminKey,
  keyVariable,
  PASSWORD_OUTPUT,
  deliveryNames,
  namesContract,
  namesFindings,
  namesRule,
  productHasOutput,
  roleName,
  roleSecretKey,
  variableCredential,
  variableResource,
  variableSetting,
  type DeliveryNames,
  type KeySource,
  type NameApp,
  type NameResource,
  type NameRole,
  type NameSystem,
  type NameVariable,
  type NamesContract,
} from "./names.js";
export {
  ProvisioningError,
  provisioningSql,
  type ProvisioningLogin,
  type ProvisioningProblem,
  type ProvisioningScript,
} from "./provisioning.js";
export {
  LOADED_STORE_KEYS,
  SETTING_LOAD_KEYS,
  heldKeys,
  isLoaded,
  keyFiles,
  loadPlan,
  loadReadme,
  loadScript,
  loadsKeys,
  type LoadKey,
  type LoadPlan,
  type LoadPlanInput,
} from "./load-keys.js";
export {
  FILE_LOAD_KEYS,
  LOAD_KEYS_SECONDS,
  LoadKeysError,
  STORE_PRODUCT_ENV_FILE,
  STORE_PRODUCT_INFISICAL,
  checkedCommand,
  credentialName,
  execCommand,
  infisicalAddress,
  infisicalLogin,
  localFileVariable,
} from "@metaobjectsdev/pack-config";
export {
  READER_ENVIRONMENT,
  READER_FILE,
  READER_KEYS_AXI,
  fileKeys,
  fileKeysReadme,
  STORE_KEY_READER,
  placesProblem,
  readableKey,
  readerNeeds,
  placesNeed,
  keysReadme,
  secretPlace,
  secretReader,
  type SecretPlace,
  type SecretReader,
} from "./secret-reader.js";
export {
  SNAPSHOT_RETRIES,
  SNAPSHOT_SEND_SECONDS,
  SnapshotServerError,
  projectDirFrom,
  snapshotStep,
  type SnapshotCall,
  type SnapshotStep,
} from "./snapshot-step.js";
export {
  BUILD_INFO_FILE,
  LABEL_APP,
  LABEL_MODEL,
  LABEL_SYSTEM,
  SETTING_DIGEST,
  SETTING_REQUIRE_IMAGE_DIGEST,
  SETTING_REQUIRE_RELEASE_TAG,
  STAMP_FILE,
  STAMP_MODEL_FILE,
  StampError,
  identityLabels,
  imageDigest,
  imageName,
  isOn,
  ownerOf,
  stampChecks,
  stampFiles,
  stampFrom,
  type StampFile,
} from "./stamp.js";
export { FILE_ROLLBACK, KEPT_RELEASES, ROLLBACK_NEW_TABLES, ROLLBACK_NOTE, ROLLBACK_SCHEMA, ROLLBACK_SECTION } from "./rollback.js";
export { CONTROL_ARGS_SH, CONTROL_LOG_LINES, CONTROL_NAME, CONTROL_PAUSE_SH, CONTROL_ROW_SH, CONTROL_ROWS_SH, FILE_CONTROL, NOTHING_PAUSABLE, STAYS_STOPPED, controlUsage } from "./control.js";
export { PRODUCTS, productFacts, type ProductCapability, type ProductFacts } from "./products.js";

export { DELIVERY_DEFINITION };

// The (app, environment) a deployment targets, as resolved nodes, so `Game.server` and
// `acme::game::Game.server` are the same app. Undefined when either does not resolve (the
// reference check reports that).
function deploymentTarget(node: MetaData): [MetaData, MetaData] | undefined {
  const app = refList(node, DEPLOYMENT_ATTR_APP)[0];
  const env = refList(node, DEPLOYMENT_ATTR_ENVIRONMENT)[0];
  if (app === undefined || env === undefined) return undefined;
  const a = resolveIn(node, DEPLOYMENT_ATTR_APP, app, [TYPE_APP]);
  const e = resolveIn(node, DEPLOYMENT_ATTR_ENVIRONMENT, env, [TYPE_ENVIRONMENT]);
  return a === undefined || e === undefined ? undefined : [a, e];
}

// An app runs once per environment: two deployments for one (app, environment) leave a
// generator to pick by load order. The error lands on the later one.
function checkDeploymentUnique(node: MetaData, ctx: ValidationContext): void {
  if (node.isAbstract) return; // a template for the deployments that extend it, never deployed itself
  const mine = deploymentTarget(node);
  const root = topLevelNodeOf(node).parent;
  if (mine === undefined || root === undefined) return;
  // ADR-0039: resolving, the deployments the model effectively holds.
  const deployments = root
    .children()
    .filter(
      (c) =>
        c.type === TYPE_DEPLOYMENT &&
        !c.isAbstract &&
        c.subType !== DEPLOYMENT_SUBTYPE_SYSTEM &&
        c.subType !== DEPLOYMENT_SUBTYPE_APP,
    );
  const first = deployments.find((d) => {
    const t = deploymentTarget(d);
    return t !== undefined && t[0] === mine[0] && t[1] === mine[1];
  });
  if (first !== undefined && first !== node) {
    ctx.error(
      ERR_DELIVERY_DUPLICATE_DEPLOYMENT,
      node,
      `${node.type}.${node.subType} "${node.name}" deploys the same app in the same environment as "${first.name}": a model has at most one deployment per (@app, @environment).`,
    );
  }
}

/**
 * The validator a platform pack attaches to its `deployment.<platform>` subtype: the @app it
 * declares itself, and one deployment per (@app, @environment). @environment is
 * deployment.base's, and the loader resolves it through the reference facet.
 */
export const validateDeployment: NodeValidator = (node, ctx) => {
  checkRefs(node, DEPLOYMENT_ATTR_APP, [TYPE_APP], ERR_DELIVERY_UNRESOLVED_REF, ctx);
  checkDeploymentUnique(node, ctx);
};

// A jurisdiction's countries are ISO 3166-1 alpha-2 codes, which a settings target's country
// is compared against; a misspelt one would match nothing.
const validateJurisdiction: NodeValidator = (node, ctx) => {
  for (const c of refList(node, LOCATION_ATTR_COUNTRIES)) {
    if (!COUNTRY_CODE_PATTERN.test(c)) {
      ctx.error(
        "ERR_BAD_ATTR_VALUE",
        node,
        `location.jurisdiction "${node.name}" @${LOCATION_ATTR_COUNTRIES} "${c}" is not an ISO 3166-1 alpha-2 code (two upper-case letters, such as DE or US).`,
      );
    }
  }
};

// `deployment.base` is abstract. Refuse it here too, with the parser's code, so it never
// loads whichever concrete siblings are registered.
const refuseAbstractDeployment: NodeValidator = (node, ctx) => {
  ctx.error(
    "ERR_ABSTRACT_SUBTYPE_AUTHORED",
    node,
    `deployment.base "${node.name}" is abstract: declare a deployment.system or a deployment.app.`,
  );
};

// A deployment sets each setting once. An estate overlay that overrides a value must reuse
// the value node's name so the overlay merges into it; a second, differently named value
// for the same @setting would sit beside the first, so it is an error. It lands on the later.
const validateValue: NodeValidator = (node, ctx) => {
  const setting = node.attr(VALUE_ATTR_SETTING);
  const deployment = node.parent;
  if (typeof setting === "string" && deployment !== undefined) {
    // ADR-0039: resolving, so a value a deployment inherits counts.
    const first = deployment.children().find((c) => c.type === TYPE_VALUE && c.attr(VALUE_ATTR_SETTING) === setting);
    if (first !== undefined && first !== node) {
      ctx.error(
        ERR_DELIVERY_DUPLICATE_SETTING,
        node,
        `${node.type}.${node.subType} "${node.name}" sets "${setting}", which "${first.name}" already sets in ${deployment.type}.${deployment.subType} "${deployment.name}". An estate overlay overriding a value has to reuse the value node's name so the overlay merges it; a second, differently named value for the same @setting is an error.`,
      );
    }
  }
  checkRefs(node, VALUE_ATTR_PRODUCED_BY, [TYPE_RESOURCE, TYPE_APP], ERR_DELIVERY_UNRESOLVED_REF, ctx);
  if (node.subType === VALUE_SUBTYPE_REF) checkOutput(node, ctx);
};

// What a value.ref may ask for, whatever the platform: `@path` extends only a URL, and an app
// produces only its addresses, the port-bearing ones only when a process declares a port. A
// platform generator maps what passes to its own references; a resource's outputs depend on
// its engine, which only the platform knows.
function checkOutput(node: MetaData, ctx: ValidationContext): void {
  const output = node.attr(VALUE_ATTR_OUTPUT) as ValueOutput;
  const where = `${node.type}.${node.subType} "${node.name}"`;
  if (node.attr(VALUE_ATTR_PATH) !== undefined && !URL_OUTPUTS.includes(output)) {
    ctx.error(ERR_DELIVERY_UNSUPPORTED_OUTPUT, node, `${where} has @path, which extends a URL, and @output ${output} is not one (${URL_OUTPUTS.join(", ")}).`);
  }
  const ref = refList(node, VALUE_ATTR_PRODUCED_BY)[0];
  const app = ref === undefined ? undefined : resolveIn(node, VALUE_ATTR_PRODUCED_BY, ref, [TYPE_APP]);
  if (app?.type !== TYPE_APP) return; // a resource's outputs depend on its engine
  if (!APP_OUTPUTS.includes(output)) {
    ctx.error(ERR_DELIVERY_UNSUPPORTED_OUTPUT, node, `${where} asks app "${app.name}" for its ${output}; an app produces ${APP_OUTPUTS.join(", ")}.`);
  } else if (PORT_OUTPUTS.includes(output) && !readProcesses(app).some((p) => p.port !== undefined)) {
    ctx.error(ERR_DELIVERY_UNSUPPORTED_OUTPUT, node, `${where} asks app "${app.name}" for its ${output}, and it declares no runtime.process @port.`);
  }
}

// A runtime.process checks health either over HTTP (@healthPath) or by running a command
// (@healthCommand), never both; @healthCommand must hold a non-empty command, one line per entry.
const validateRuntimeProcess: NodeValidator = (node, ctx) => {
  const healthPath = node.attr(RUNTIME_ATTR_HEALTH_PATH);
  const healthCommand = node.attr(RUNTIME_ATTR_HEALTH_COMMAND);
  if (healthPath !== undefined && healthCommand !== undefined) {
    ctx.error(
      ERR_DELIVERY_HEALTH_CONFLICT,
      node,
      `runtime.process "${node.name}" sets both @${RUNTIME_ATTR_HEALTH_PATH} and @${RUNTIME_ATTR_HEALTH_COMMAND}: a process checks health over HTTP or by a command, not both.`,
    );
  }
  if (healthCommand !== undefined) {
    const list = Array.isArray(healthCommand)
      ? healthCommand
      : typeof healthCommand === "string"
        ? [healthCommand]
        : [];
    const blank = list.length === 0 || typeof list[0] !== "string" || list[0].trim() === "";
    // Deploy files write the command on one line.
    if (blank || list.some((arg) => typeof arg === "string" && /[\u0000-\u001f\u007f]/.test(arg))) {
      ctx.error(
        "ERR_BAD_ATTR_VALUE",
        node,
        `runtime.process "${node.name}" @${RUNTIME_ATTR_HEALTH_COMMAND} must be a non-empty list whose first element is the command to run, with no line break or other control character in any element.`,
      );
    }
  }
};

export const provider: MetaDataTypeProvider = {
  id: DELIVERY_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", SYSTEMS_CORE_PROVIDER_ID],
  description:
    "Delivery: location.jurisdiction / .region / .zone, environment.stage, deployment.system / .app, provision.resource, build.*, runtime.process, and value.literal / value.ref for the platform deployments.",
  registerTypes(registry: TypeRegistry): void {
    const { factories, validators } = packTypeMaps(DELIVERY_DEFINITION, {
      [TYPE_VALUE]: validateValue,
      [`${TYPE_DEPLOYMENT}.${DEPLOYMENT_SUBTYPE_BASE}`]: refuseAbstractDeployment,
      [`${TYPE_LOCATION}.${LOCATION_SUBTYPE_JURISDICTION}`]: validateJurisdiction,
      [`${TYPE_RUNTIME}.${RUNTIME_SUBTYPE_PROCESS}`]: validateRuntimeProcess,
    });
    applyProviderDefinition(registry, DELIVERY_DEFINITION, factories, validators);
    registry.registerModelRule(placementRule);
    registry.registerModelRule(residencyRule);
    registry.registerModelRule(namesRule);
    registry.registerModelRule(settingsRule);
  },
};
