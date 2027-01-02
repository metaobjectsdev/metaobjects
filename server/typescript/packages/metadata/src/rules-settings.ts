// ADR-0066 — the project settings the business-rules vocabulary reads, from the `rules`
// and `verify` blocks of `.metaobjects/config.json`. Every port reads the same keys with
// the same defaults. A key that is absent takes its default, which is always the
// behaviour a project had before the setting existed: no project declared an operation or
// a transition before 1.3.0, so every default here is the safe one.

/** `rules.permissions.names`: how strongly `verify` asks for an explicit `@permission`.
 *  `derive` (default) says nothing, `advise` warns, `require` fails the build. */
export const RULES_PERMISSION_NAMES = ["derive", "advise", "require"] as const;
export type RulesPermissionNames = (typeof RULES_PERMISSION_NAMES)[number];

/** `rules.lifecycle.create`: whether a create may start a row in any state (`any`) or only
 *  in the initial one (`initial`, default). No effect yet: validated and stored, and read by
 *  nothing until the enforcing shells land. */
export const RULES_LIFECYCLE_CREATE = ["initial", "any"] as const;
export type RulesLifecycleCreate = (typeof RULES_LIFECYCLE_CREATE)[number];

/** `rules.lifecycle.commands`: which transitions derive a command of their own.
 *  `unclaimed` (default): those no declared command lists in `@transitions`. */
export const RULES_LIFECYCLE_COMMANDS = ["unclaimed", "all", "none"] as const;
export type RulesLifecycleCommands = (typeof RULES_LIFECYCLE_COMMANDS)[number];

/** `verify.lifecycle.unreachable`: the severity of an unreachable state, and of a
 *  transition that starts only from unreachable states. `warn` (default), `error`, `off`. */
export const VERIFY_LIFECYCLE_UNREACHABLE = ["warn", "error", "off"] as const;
export type VerifyLifecycleUnreachable = (typeof VERIFY_LIFECYCLE_UNREACHABLE)[number];

/** `verify.requirements.missing`: whether the requirement gate advises a project that declares
 *  writable entities and no requirement of its own (`WARN_REQUIREMENT_LEDGER_EMPTY`). `warn`
 *  (default) or `off`. Never `error`: the advisory cannot fail a build (captain's ruling,
 *  2026-12-05). */
export const VERIFY_REQUIREMENTS_MISSING = ["warn", "off"] as const;
export type VerifyRequirementsMissing = (typeof VERIFY_REQUIREMENTS_MISSING)[number];

/** `verify.requirements.verified`: whether a live level 4 or 5 functional requirement whose
 *  generated requirement test has not passed (`WARN_REQUIREMENT_LIVE_NOT_VERIFIED`) fails the
 *  build. `warn` (default) reports a warning when results are given and "not measured" when no
 *  results file is given; `required` makes any unproven live requirement — or a missing results
 *  file — an error, matching `--require-verified`. */
export const VERIFY_REQUIREMENTS_VERIFIED = ["warn", "required"] as const;
export type VerifyRequirementsVerified = (typeof VERIFY_REQUIREMENTS_VERIFIED)[number];

/** `verify.requirements.levels`: whether every requirement of the project's own needs a place in
 *  the tree. `optional` (default) asks nothing new; `required` refuses a requirement with no
 *  level, a tree that does not start at level 1, and a functional level 5 with no level 4
 *  directly above it. */
export const VERIFY_REQUIREMENTS_LEVELS = ["optional", "required"] as const;
export type VerifyRequirementsLevels = (typeof VERIFY_REQUIREMENTS_LEVELS)[number];

/** The resolved settings, every absent key at its default. */
export interface RulesSettings {
  readonly permissionNames: RulesPermissionNames;
  readonly lifecycleCreate: RulesLifecycleCreate;
  readonly lifecycleCommands: RulesLifecycleCommands;
  readonly lifecycleUnreachable: VerifyLifecycleUnreachable;
  readonly requirementsMissing: VerifyRequirementsMissing;
  readonly requirementsVerified: VerifyRequirementsVerified;
  readonly requirementsLevels: VerifyRequirementsLevels;
  /** `verify.requirements.levelOne`: how many functional level 1 requirements the project has of
   *  its own. `undefined` (default) counts nothing. */
  readonly requirementsLevelOne: number | undefined;
  /** `verify.requirements.answered`: the packages whose non-functional requirements with no
   *  level, or at level 3 or deeper, each need an answer. Empty (default) asks nothing. */
  readonly requirementsAnswered: readonly string[];
}

export const DEFAULT_RULES_SETTINGS: RulesSettings = {
  permissionNames: "derive",
  lifecycleCreate: "initial",
  lifecycleCommands: "unclaimed",
  lifecycleUnreachable: "warn",
  requirementsMissing: "warn",
  requirementsVerified: "warn",
  requirementsLevels: "optional",
  requirementsLevelOne: undefined,
  requirementsAnswered: [],
};

/** The `rules` and `verify` config blocks as written; every key optional. */
export interface RulesConfigBlocks {
  readonly rules?: {
    readonly permissions?: { readonly names?: RulesPermissionNames | undefined } | undefined;
    readonly lifecycle?: {
      readonly create?: RulesLifecycleCreate | undefined;
      readonly commands?: RulesLifecycleCommands | undefined;
    } | undefined;
  } | undefined;
  readonly verify?: {
    readonly lifecycle?: { readonly unreachable?: VerifyLifecycleUnreachable | undefined } | undefined;
    readonly requirements?: {
      readonly missing?: VerifyRequirementsMissing | undefined;
      readonly verified?: VerifyRequirementsVerified | undefined;
      readonly levels?: VerifyRequirementsLevels | undefined;
      readonly levelOne?: number | undefined;
      readonly answered?: readonly string[] | undefined;
    } | undefined;
  } | undefined;
}

/**
 * The settings of the project a node was loaded for: the root's `rulesSettings`, which the
 * project-aware load sets from `.metaobjects/config.json` (as it sets `naming` and `wire`). A tree
 * loaded with no project has the defaults. Generators read this; `meta verify` reads the same
 * settings from its collection.
 */
export function rulesSettingsOfModel(node: { root(): unknown }): RulesSettings {
  return (node.root() as { rulesSettings?: RulesSettings | undefined }).rulesSettings ?? DEFAULT_RULES_SETTINGS;
}

/** The settings a config declares, each absent key at its default. */
export function rulesSettingsOf(cfg: RulesConfigBlocks): RulesSettings {
  return {
    permissionNames: cfg.rules?.permissions?.names ?? DEFAULT_RULES_SETTINGS.permissionNames,
    lifecycleCreate: cfg.rules?.lifecycle?.create ?? DEFAULT_RULES_SETTINGS.lifecycleCreate,
    lifecycleCommands: cfg.rules?.lifecycle?.commands ?? DEFAULT_RULES_SETTINGS.lifecycleCommands,
    lifecycleUnreachable: cfg.verify?.lifecycle?.unreachable ?? DEFAULT_RULES_SETTINGS.lifecycleUnreachable,
    requirementsMissing: cfg.verify?.requirements?.missing ?? DEFAULT_RULES_SETTINGS.requirementsMissing,
    requirementsVerified: cfg.verify?.requirements?.verified ?? DEFAULT_RULES_SETTINGS.requirementsVerified,
    requirementsLevels: cfg.verify?.requirements?.levels ?? DEFAULT_RULES_SETTINGS.requirementsLevels,
    requirementsLevelOne: cfg.verify?.requirements?.levelOne,
    requirementsAnswered: cfg.verify?.requirements?.answered ?? DEFAULT_RULES_SETTINGS.requirementsAnswered,
  };
}
