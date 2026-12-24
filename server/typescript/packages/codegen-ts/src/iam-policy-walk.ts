// What the generated `iam` policy reads (the `iam` library's second phase): the library's objects
// in this project's model, and the permissions the model asks about.
//
// Engine, not emit: an ejected copy of the renderer keeps calling this walk. The objects are found
// by the library's package, which a copy made with `meta eject iam` keeps, so an owned copy of the
// library works the same as the shipped one.

import { FIELD_ATTR_MAX_LENGTH, PACKAGE_SEPARATOR, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { contractSpecifier } from "./contract-walk.js";
import { effectivePackage } from "./docs-paths.js";
import { CodegenError } from "./errors.js";
import type { GenContext } from "./generator.js";
import { DEFAULT_OUTPUT_LAYOUT, entityOutputPath, type ResolvedTarget } from "./import-path.js";
import type { RenderContext } from "./render-context.js";
import { modelPermissionsOf } from "./service-walk.js";
import { hasWritableRdbSource } from "./source-detect.js";

/** The stable name of the policy generator, which `security-tests` looks for in the run. */
export const IAM_POLICY_STABLE_NAME = "iam-policy";

/** The package the `iam` library declares. */
export const IAM_PACKAGE = "metaobjects::iam";

/** The library objects the policy and its tests read, with the fields they use. */
export const IAM_POLICY_OBJECTS = {
  User: ["id", "status"],
  GroupType: ["id"],
  Group: ["id", "groupTypeId", "organisationId"],
  Role: ["id", "organisationId", "groupTypeId"],
  Permission: ["id", "key"],
  GroupMember: ["userId", "groupId", "status"],
  RolePermission: ["roleId", "permissionId"],
  UserRole: ["userId", "roleId"],
  GroupMemberRole: ["userId", "groupId", "roleId"],
} as const satisfies Readonly<Record<string, readonly string[]>>;
export type IamPolicyObject = keyof typeof IAM_POLICY_OBJECTS;

export interface IamPolicyModel {
  readonly objects: Readonly<Record<IamPolicyObject, MetaObject>>;
  /** Every permission of the model (`modelPermissionsOf`), sorted. */
  readonly permissions: readonly string[];
}

/** Where the generated modules go, relative to the entity module's target. */
export const IAM_PERMISSIONS_PATH = "security/permissions.ts";
export const IAM_POLICY_PATH = "security/policy.ts";
/** The policy test's file name; `security-tests` writes it beside its own suite. */
export const IAM_POLICY_TEST_FILE = "policy.test.ts";

/**
 * The policy's model, or undefined when the model asks about no permission. Refused, naming what
 * is missing, when the library's objects are not in the model or have no table.
 */
export function iamPolicyModelOf(root: MetaRoot, covers?: GenContext["entityModuleCovers"]): IamPolicyModel | undefined {
  const fail = (what: string): never => {
    throw new CodegenError(`${IAM_POLICY_STABLE_NAME}: ${what}`);
  };
  const permissions = modelPermissionsOf(root);
  if (permissions.length === 0) return undefined;
  const objects = {} as Record<IamPolicyObject, MetaObject>;
  for (const [name, fields] of Object.entries(IAM_POLICY_OBJECTS) as [IamPolicyObject, readonly string[]][]) {
    const fqn = `${IAM_PACKAGE}${PACKAGE_SEPARATOR}${name}`;
    const obj = root.findObject(fqn);
    if (obj === undefined || !hasWritableRdbSource(obj)) {
      return fail(
        `the policy reads the iam library's tables, and '${fqn}' ${obj === undefined ? "is not in the model" : "has no table"}. ` +
          `Add "iam/db" to "libraries" in .metaobjects/config.json, or leave this generator out.`,
      );
    }
    // ADR-0039: resolving; `id` is inherited from the library's abstract base.
    for (const f of fields) if (obj.findField(f) === undefined) fail(`'${fqn}' has no field '${f}', which the policy reads.`);
    if (covers !== undefined && !covers(obj)) {
      fail(`no generator in this run emits the entity module of '${fqn}', which the policy imports. Widen the entity-module generator's filter to include it.`);
    }
    objects[name] = obj;
  }
  const max = objects.Permission.findField("key")!.attr(FIELD_ATTR_MAX_LENGTH);
  const long = typeof max === "number" ? permissions.find((p) => p.length > max) : undefined;
  if (long !== undefined) fail(`permission '${long}' is longer than the ${max} characters Permission.key holds. Declare a shorter @permission.`);
  return { objects, permissions };
}

/** Where a file of the entity module's target is imported from, by the file at `from` in `self`. */
export function entityTargetSpecifier(from: string, file: string, self: ResolvedTarget, ctx: RenderContext): string {
  const target = ctx.entityModuleTarget;
  if (self.name === target.name) return contractSpecifier(from, file, ctx.extStyle);
  if (target.importBase === undefined) {
    throw new CodegenError(
      `Cannot emit cross-target import: target "${target.name}" has no importBase. Set importBase on the target that holds the entity modules.`,
    );
  }
  return `${target.importBase}/${file.replace(/\.ts$/, "")}`;
}

/** The entity module of `obj`, relative to its target. */
export function entityModuleFile(obj: MetaObject, ctx: RenderContext): string {
  return entityOutputPath(ctx.entityModuleTarget.outputLayout ?? DEFAULT_OUTPUT_LAYOUT, effectivePackage(obj), `${obj.name}.ts`);
}

/** The render context of the policy's files, refused outside the target that holds the tables. */
export function iamPolicyRenderContext(ctx: GenContext): RenderContext {
  const rc = ctx.renderContext;
  if (rc === undefined) throw new CodegenError(`${IAM_POLICY_STABLE_NAME}: a render context is required; run it through runGen.`);
  if (rc.selfTarget.name !== rc.entityModuleTarget.name || !rc.selfTarget.runtime) {
    throw new CodegenError(
      `${IAM_POLICY_STABLE_NAME}: the policy reads the entity modules' tables, so it goes to their target "${rc.entityModuleTarget.name}", and that target must be a runtime one.`,
    );
  }
  return rc;
}
