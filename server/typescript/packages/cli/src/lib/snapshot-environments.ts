import { lookupCanonical, type MetaData } from "@metaobjectsdev/metadata";
import { PACKAGE_SEPARATOR } from "@metaobjectsdev/metadata/constants";
import type { WholeModel } from "./load-whole-model.js";

// `environment.stage` is not in the default bundle: a project that declares environments lists
// the provider that registers it. Core has no constant for these names.
const TYPE_ENVIRONMENT = "environment";
const ENVIRONMENT_SUBTYPE_STAGE = "stage";
const ENVIRONMENT_ATTR_PURPOSE = "purpose";
const ENVIRONMENT_ATTR_LIFESPAN = "lifespan";
const ENVIRONMENT_ATTR_OWNER = "owner";

/** What the model says about one environment, as the `environments` and `runtime` blocks hold it. */
export interface EnvironmentFacts {
  purpose?: string;
  lifespan?: string;
  /** The full name of the organization, or the unit of one, that operates it. */
  owner?: string;
}

/** The environment a snapshot was made for: `header.environment` and the `runtime` block's data. */
export interface SnapshotEnvironment {
  name: string;
  runtime: EnvironmentFacts & { purposeDeclared: boolean };
}

/** Every environment the loaded model holds, by full name, in model order. */
export function declaredEnvironments(model: WholeModel): Map<string, EnvironmentFacts> {
  const stages = model.root
    .children()
    .filter((n) => n.type === TYPE_ENVIRONMENT && n.subType === ENVIRONMENT_SUBTYPE_STAGE && !n.isAbstract);
  return new Map(stages.map((n) => [n.resolutionKey(), factsOf(model, n)]));
}

/**
 * The declared environment `given` names, by its full name or its short one. A project that
 * declares none has nothing to check the name against, so it is taken as given and its purpose
 * is recorded as not declared.
 */
export function environmentNamed(
  given: string,
  declared: ReadonlyMap<string, EnvironmentFacts>,
): SnapshotEnvironment {
  if (declared.size === 0) return { name: given, runtime: { purposeDeclared: false } };

  const names = [...declared.keys()];
  const matches = declared.has(given) ? [given] : names.filter((n) => n.split(PACKAGE_SEPARATOR).at(-1) === given);
  const [name] = matches;
  if (name === undefined) {
    throw new Error(`--environment ${given} is not an environment this project declares: ${names.join(", ")}.`);
  }
  if (matches.length > 1) {
    throw new Error(`--environment ${given} names ${matches.length} environments. Pass one full name: ${matches.join(", ")}.`);
  }
  const facts = declared.get(name) ?? {};
  return { name, runtime: { purposeDeclared: facts.purpose !== undefined, ...facts } };
}

function factsOf({ root, registry }: WholeModel, stage: MetaData): EnvironmentFacts {
  // An attribute left out has the default its definition gives: a reader sees `standing`, not a gap.
  const schemas = registry.attrsOf(stage.type, stage.subType);
  const text = (attr: string): string | undefined => {
    const value = stage.attr(attr) ?? schemas.find((s) => s.name === attr)?.default;
    return typeof value === "string" ? value : undefined;
  };
  const purpose = text(ENVIRONMENT_ATTR_PURPOSE);
  const lifespan = text(ENVIRONMENT_ATTR_LIFESPAN);
  // The loader has already written the reference in full. A text that names no node is left out:
  // it could be anything, a contact detail included.
  const ref = text(ENVIRONMENT_ATTR_OWNER);
  const owner = ref !== undefined && lookupCanonical(root, ref) !== undefined ? ref : undefined;
  return {
    ...(purpose !== undefined ? { purpose } : {}),
    ...(lifespan !== undefined ? { lifespan } : {}),
    ...(owner !== undefined ? { owner } : {}),
  };
}
