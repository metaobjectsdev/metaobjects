// The rules names of a model, one record per metadata package (ADR-0067 §1, layer 0; ADR-0066).
//
// The names layer is the tether between the model and hand-written code: a body, a policy or a
// grant table that names a state, a transition, a permission or an error code through these
// constants stops compiling when the model renames it. This walk collects what the model DERIVES
// as well as what it declares, from the same functions `meta verify`'s rules gate uses
// (`@metaobjectsdev/metadata`: lifecyclesOf, derivedCommandsOf, operationPermission,
// commandPermission), so a generated constant and a verify message cannot name two different
// permissions.
//
// It is engine, not emit: `rulesNamesFile()` renders these records, and an ejected copy of its
// renderer keeps calling this walk, so what the model means stays packaged while the file's shape
// is the adopter's.

import type { GenContext, Generator } from "./generator.js";
import {
  APP_ATTR_SCHEDULE,
  APP_ATTR_TIME_ZONE,
  APP_SUBTYPE_JOB,
  OPERATION_ATTR_ERRORS,
  OPERATION_ATTR_TRANSITIONS,
  OPERATION_SUBTYPE_COMMAND,
  RESERVED_ERROR_CODES,
  SYSTEM_SUBTYPE_SOFTWARE,
  TYPE_APP,
  TYPE_RESOURCE,
  TYPE_SYSTEM,
  claimedTransitions,
  commandPermission,
  derivedCommandsOf,
  effectivePackageOf,
  isMetaObject,
  isOwnTopLevel,
  isPublicPoint,
  lifecyclesOf,
  modelEntities,
  modelOperations,
  operationPermission,
  operationTarget,
  rulesSettingsOfModel,
  terminalStates,
  topLevelNodeOf,
  transitionFrom,
  transitionTo,
  type MetaData,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";

/** The default time zone of a scheduled job when `@timeZone` is absent. */
const UTC_TIME_ZONE = "UTC";

/** The wire codes the enforcing shell answers on its own (ADR-0066 §6): the first five of the
 *  reserved codes. The rest of `RESERVED_ERROR_CODES` belongs to the API contract's transport. */
export const SHELL_ERROR_CODES = RESERVED_ERROR_CODES.slice(0, 5) as readonly string[];

/** One transition of a lifecycle. */
export interface RulesNamesTransition {
  readonly name: string;
  readonly from: readonly string[];
  readonly to: string | undefined;
}

/** One lifecycle of an entity: an enum field with at least one transition. */
export interface RulesNamesLifecycle {
  /** The lifecycle's field. */
  readonly field: string;
  readonly states: readonly string[];
  /** The enum's @default (the loader refuses a lifecycle without one). */
  readonly initial: string | undefined;
  readonly terminal: readonly string[];
  readonly transitions: readonly RulesNamesTransition[];
}

/** A command derived from a transition (ADR-0066 §2): it takes the key and makes the transition. */
export interface RulesNamesCommand {
  /** The command's name, which is the transition's. */
  readonly name: string;
  /** The field of the lifecycle the transition belongs to. */
  readonly lifecycle: string;
  /** The permission it asks the policy about; undefined when the transition is `@public`. */
  readonly permission: string | undefined;
}

/** An entity's lifecycles and derived commands. */
export interface RulesNamesEntity {
  readonly name: string;
  readonly lifecycles: readonly RulesNamesLifecycle[];
  /** Empty for an abstract entity or one with no source, which derive no command. */
  readonly commands: readonly RulesNamesCommand[];
}

/** A declared operation. */
export interface RulesNamesOperation {
  readonly name: string;
  /** The full name of the API that declares it (`acme::shipping::Shipping`). An operation two APIs
   *  declare identically is listed once, with the first of them. */
  readonly api: string;
  readonly kind: "command" | "query";
  /** The permission it asks the policy about; undefined when it is `@public`. */
  readonly permission: string | undefined;
  /** The transitions a command may make (`@transitions`). */
  readonly transitions: readonly string[];
  /** The business errors a command's body may return (`@errors`). */
  readonly errors: readonly string[];
}

/** The rules names of one metadata package. */
export interface RulesNamesPackage {
  /** The package (`acme::shop`), or `""` for a model with none. */
  readonly package: string;
  /** Entities of the package with at least one lifecycle, in model order. */
  readonly entities: readonly RulesNamesEntity[];
  /** The package's declared operations, once each, in model order. */
  readonly operations: readonly RulesNamesOperation[];
  /** Every permission a point of the package asks about, sorted and once each. */
  readonly permissions: readonly string[];
  /** Every business error the package's commands declare, sorted and once each. */
  readonly errors: readonly string[];
}

export interface RulesNamesOpts {
  /** Narrow which entities are walked (a generator's `filter`). An operation is kept when its
   *  target entity matches; for one with no target, see `filtered`. */
  readonly matches?: (obj: MetaData) => boolean;
  /**
   * True when `matches` is a generator's own `filter`. An operation whose target cannot be derived
   * (a query from one value object to another, with no `@objectRef`) is then placed by the rule
   * every rules layer uses for it, its PACKAGE (ADR-0067: one service per package, whose surface is
   * the package's operations): it is kept only where `matches` keeps an object of that package
   * (see `untargetedOperationPlaced`). Absent or false: every such operation is kept, as before.
   */
  readonly filtered?: boolean;
}

/** One declared operation whose target cannot be derived. */
export interface UntargetedOperation {
  readonly package: string;
  readonly name: string;
}

/** Whether `matches` keeps an object of package `pkg`: where an untargeted operation of `pkg` goes. */
export function untargetedOperationPlaced(root: MetaData, pkg: string, matches: (obj: MetaData) => boolean): boolean {
  return root.children().some((c) => isMetaObject(c) && packageOf(c) === pkg && matches(c));
}

/** The model's declared operations whose target cannot be derived, once each, in model order. */
export function untargetedOperationsOf(root: MetaData): UntargetedOperation[] {
  const seen = new Set<string>();
  const out: UntargetedOperation[] = [];
  for (const op of modelOperations(root)) {
    if (operationTarget(op) !== undefined) continue;
    const pkg = packageOf(op);
    const id = `${pkg}\u0000${op.name.toLowerCase()}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ package: pkg, name: op.name });
  }
  return out;
}

function strings(node: MetaData, attr: string): string[] {
  const v = node.attr(attr);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function packageOf(node: MetaData): string {
  return effectivePackageOf(topLevelNodeOf(node));
}

function entityNames(entity: MetaData, claimed: ReturnType<typeof claimedTransitions>, root: MetaData): RulesNamesEntity | undefined {
  const lifecycles = lifecyclesOf(entity);
  if (lifecycles.length === 0) return undefined;
  const lifecycleOf = new Map<MetaData, string>();
  const out: RulesNamesLifecycle[] = lifecycles.map((l) => {
    for (const t of l.transitions) lifecycleOf.set(t, l.field.name);
    return {
      field: l.field.name,
      states: l.states,
      initial: l.initial,
      terminal: terminalStates(l),
      transitions: l.transitions.map((t) => ({ name: t.name, from: transitionFrom(t), to: transitionTo(t) })),
    };
  });
  const commands = derivedCommandsOf(entity, claimed, rulesSettingsOfModel(root)).map((t) => ({
    name: t.name,
    lifecycle: lifecycleOf.get(t) ?? "",
    permission: commandPermission(entity, t),
  }));
  return { name: entity.name, lifecycles: out, commands };
}

function operationNames(op: MetaData): RulesNamesOperation {
  const kind = op.subType === OPERATION_SUBTYPE_COMMAND ? "command" : "query";
  return {
    name: op.name,
    api: topLevelNodeOf(op).resolutionKey(),
    kind,
    permission: isPublicPoint(op) ? undefined : operationPermission(op),
    transitions: kind === "command" ? strings(op, OPERATION_ATTR_TRANSITIONS) : [],
    errors: kind === "command" ? strings(op, OPERATION_ATTR_ERRORS) : [],
  };
}

/**
 * The rules names of every package that declares a lifecycle or an operation, sorted by package.
 * A package that declares neither has no record, so a model with no rules vocabulary yields `[]`.
 */
export function rulesNamesOf(root: MetaData, opts: RulesNamesOpts = {}): RulesNamesPackage[] {
  const matches = opts.matches ?? (() => true);
  const claimed = claimedTransitions(root);
  const byPackage = new Map<string, { entities: RulesNamesEntity[]; operations: RulesNamesOperation[] }>();
  const bucket = (pkg: string) => {
    let b = byPackage.get(pkg);
    if (b === undefined) { b = { entities: [], operations: [] }; byPackage.set(pkg, b); }
    return b;
  };

  for (const entity of modelEntities(root)) {
    if (!matches(entity)) continue;
    const names = entityNames(entity, claimed, root);
    if (names !== undefined) bucket(packageOf(entity)).entities.push(names);
  }

  // One operation declared identically by two APIs (a versioned API) is one operation (O6), so
  // it is listed once.
  const seen = new Set<string>();
  for (const op of modelOperations(root)) {
    const target = operationTarget(op);
    if (target !== undefined && !matches(target)) continue;
    const pkg = packageOf(op);
    if (target === undefined && opts.filtered === true && !untargetedOperationPlaced(root, pkg, matches)) continue;
    const id = `${pkg}\u0000${op.name.toLowerCase()}`;
    if (seen.has(id)) continue;
    seen.add(id);
    bucket(pkg).operations.push(operationNames(op));
  }

  return [...byPackage.keys()].sort().map((pkg) => {
    const { entities, operations } = byPackage.get(pkg)!;
    const permissions = new Set<string>();
    for (const e of entities) for (const c of e.commands) if (c.permission !== undefined) permissions.add(c.permission);
    for (const o of operations) if (o.permission !== undefined) permissions.add(o.permission);
    const errors = new Set(operations.flatMap((o) => o.errors));
    return {
      package: pkg,
      entities,
      operations,
      permissions: [...permissions].sort(),
      errors: [...errors].sort(),
    };
  });
}

/** One scheduled `app.job` of a `system.software`. */
export interface SystemJobSchedule {
  readonly name: string;
  readonly schedule: string;
  readonly timeZone: string;
  /** The job's address in the model: `acme::shipping::Warehouse.nightlyExport`. */
  readonly fullName: string;
}

/** The scheduled jobs of one own `system.software`. */
export interface SystemJobsGroup {
  readonly package: string;
  readonly system: string;
  readonly jobs: readonly SystemJobSchedule[];
}

/** One `resource.*` of a `system.software`. */
export interface SystemResource {
  readonly name: string;
  /** The resource's subtype: `objectStore`, `queue`, `rdb`, `stream`, … */
  readonly kind: string;
  /** The resource's address in the model: `acme::shipping::Warehouse.drops`. */
  readonly fullName: string;
}

/** The resources of one own `system.software`. */
export interface SystemResourcesGroup {
  readonly package: string;
  readonly system: string;
  readonly resources: readonly SystemResource[];
}

/** The model address of a system's child, as the loader's systems rules write it. */
function childFullName(system: MetaData, child: MetaData): string {
  return `${system.resolutionKey()}.${child.name}`;
}

/** The project's own `system.software` nodes the walk writes for, in model order. */
function ownSystems(root: MetaData, opts: RulesNamesOpts): MetaData[] {
  const matches = opts.matches ?? (() => true);
  return root.children().filter((node) =>
    node.type === TYPE_SYSTEM && node.subType === SYSTEM_SUBTYPE_SOFTWARE &&
    isOwnTopLevel(root as MetaRoot, node) &&
    (opts.filtered !== true || untargetedOperationPlaced(root, packageOf(node), matches)));
}

/** Every own `system.software` with at least one resource, in model order. */
export function systemResourcesOf(root: MetaData, opts: RulesNamesOpts = {}): SystemResourcesGroup[] {
  return ownSystems(root, opts)
    .map((node) => ({
      package: packageOf(node),
      system: node.name,
      resources: node.children()
        .filter((child) => child.type === TYPE_RESOURCE)
        .map((child) => ({ name: child.name, kind: child.subType, fullName: childFullName(node, child) })),
    }))
    .filter((group) => group.resources.length > 0);
}

/**
 * Whether an object's own `<stem>.names.ts` takes the path a system's file would have. The caller
 * then leaves the system's file out: this warns, naming both.
 */
export function namesFileTaken(ctx: GenContext, pkg: string, stem: string, what: string): boolean {
  if (ctx.config.outputLayout !== "package" && pkg !== "") return false;
  const owner = ctx.loadedRoot.children().find((c) => isMetaObject(c) && c.name === stem && packageOf(c) === pkg);
  if (owner === undefined) return false;
  ctx.warn(`no names file for ${what}: ${stem}.names.ts is the names file of "${owner.resolutionKey()}". Rename one of the two.`);
  return true;
}

function nonEmptyString(node: MetaData, attr: string): string | undefined {
  const v = node.attr(attr);
  return typeof v === "string" && v !== "" ? v : undefined;
}

/**
 * Every own `system.software` with at least one `app.job` declaring `@schedule`, in model order.
 * A model with no scheduled job yields `[]`.
 */
export function systemJobsOf(root: MetaData, opts: RulesNamesOpts = {}): SystemJobsGroup[] {
  const out: SystemJobsGroup[] = [];
  for (const node of ownSystems(root, opts)) {
    const jobs: SystemJobSchedule[] = [];
    for (const child of node.children()) {
      if (child.type !== TYPE_APP || child.subType !== APP_SUBTYPE_JOB) continue;
      const schedule = nonEmptyString(child, APP_ATTR_SCHEDULE);
      if (schedule === undefined) continue;
      jobs.push({
        name: child.name,
        schedule,
        timeZone: nonEmptyString(child, APP_ATTR_TIME_ZONE) ?? UTC_TIME_ZONE,
        fullName: childFullName(node, child),
      });
    }
    if (jobs.length > 0) out.push({ package: packageOf(node), system: node.name, jobs });
  }
  return out;
}

/**
 * Warn, once per run, about each operation with no derivable target that no rules names entry
 * writes: every entry of `self`'s name has a `filter`, and none of them keeps an object of the
 * operation's package. Called by each entry; only the run's first entry of that name speaks, so
 * the warning appears once however many entries there are. With no `ctx.generators` (a direct
 * `.generate(ctx)` call) `self` is the only entry.
 */
export function warnUnplacedOperations(ctx: GenContext, self: Generator): void {
  const peers = ctx.generators?.filter((g) => g.name === self.name) ?? [self];
  if (peers[0] !== self) return;
  const filters: ((obj: MetaObject) => boolean)[] = [];
  for (const g of peers) {
    if (g.filter === undefined) return;
    filters.push(g.filter);
  }
  for (const op of untargetedOperationsOf(ctx.loadedRoot)) {
    const placed = filters.some((f) => untargetedOperationPlaced(ctx.loadedRoot, op.package, (obj) => isMetaObject(obj) && f(obj)));
    if (placed) continue;
    const where = op.package === "" ? "the root package" : `package "${op.package}"`;
    ctx.warn(
      `operation "${op.package === "" ? op.name : `${op.package}.${op.name}`}" has no target that can be derived, and no ` +
        `${self.name} entry's filter keeps an object of ${where}, so no rules.names.ts lists it. Declare @objectRef on ` +
        `it to place it with that entity, or let one entry's filter keep an object of ${where}.`,
    );
  }
}
