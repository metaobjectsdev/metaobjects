// The text of the generated `iam` policy: the permission list, the policy that answers from the
// library's tables, and the test that proves the policy against a real database.
//
// This is the emit step only. What it reads comes from `iamPolicyModelOf` (engine).

import { timersGenerateOf } from "@metaobjectsdev/metadata";
import { GENERATED_EDIT_NOTE, GENERATED_HEADER } from "../constants.js";
import { writeDbType } from "../dialect-module.js";
import {
  IAM_PERMISSIONS_PATH,
  IAM_POLICY_PATH,
  entityModuleFile,
  entityTargetSpecifier,
  type IamPolicyModel,
  type IamPolicyObject,
} from "../iam-policy-walk.js";
import type { ResolvedTarget } from "../import-path.js";
import type { RenderContext } from "../render-context.js";
import { runtimeSpecifierFrom } from "../service-walk.js";
import { tphStorageObject } from "../tph.js";
import type { RequirementTestFramework } from "../requirement-walk.js";
import { rowCheckOn } from "../service-tenancy.js";
import { TEST_RUNNER_MODULE } from "./security-tests.js";
import { str, TsWriter } from "../writer/ts-writer.js";

function header(w: TsWriter, ...lines: string[]): void {
  w.header(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`, ...lines.map((l) => `// ${l}`));
}

/** The library's Drizzle tables, imported on first use into the file at `path` of target `self`. */
function tablesOf(w: TsWriter, model: IamPolicyModel, path: string, self: ResolvedTarget, ctx: RenderContext) {
  return (name: IamPolicyObject): string => {
    const obj = model.objects[name];
    return w.use(ctx.collectionName(obj), entityTargetSpecifier(path, entityModuleFile(tphStorageObject(obj), ctx), self, ctx));
  };
}

/** `security/permissions.ts`: every permission of the model, as constants and a type. */
export function renderIamPermissions(model: IamPolicyModel): string {
  const w = new TsWriter();
  header(w, "Every permission the model asks about: each declared @permission, and each name derived from a point that declares none.");
  w.doc("Every permission of the model, sorted. The `key` of a row in the iam permission table is one of these.");
  w.block("export const Permissions = [", () => {
    for (const p of model.permissions) w.line(`${str(p)},`);
  }, "] as const;");
  w.line("export type Permission = (typeof Permissions)[number];");
  w.blank();
  w.line("const declared: ReadonlySet<string> = new Set(Permissions);");
  w.blank();
  w.doc("Whether the model declares `value` as a permission.");
  w.block("export function isPermission(value: string): value is Permission {", () => {
    w.line("return declared.has(value);");
  });
  return w.toString();
}

/** `security/policy.ts`: the policy, and what keeps the permission table in step with the model. */
export function renderIamPolicy(model: IamPolicyModel, ctx: RenderContext): string {
  const w = new TsWriter();
  header(w, "The policy the generated services and routes ask, answered from the iam library's tables.");
  const t = tablesOf(w, model, IAM_POLICY_PATH, ctx.selfTarget, ctx);
  // ADR-0073: with the row check off nothing passes a row, and the file is what it was before.
  const rowCheck = rowCheckOn(ctx.loadedRoot);
  const own = entityTargetSpecifier(IAM_POLICY_PATH, IAM_PERMISSIONS_PATH, ctx.selfTarget, ctx);
  const permission = w.useType("Permission", own);
  const op = (name: string): string => w.use(name, "drizzle-orm");
  const users = t("User");
  const groups = t("Group");
  const roles = t("Role");
  const permissions = t("Permission");
  const members = t("GroupMember");
  const rolePermissions = t("RolePermission");
  const userRoles = t("UserRole");
  const memberRoles = t("GroupMemberRole");

  writeDbType(w, ctx.dialect);
  w.line(`type UserId = (typeof ${users}.$inferSelect)["id"];`);
  w.line(`type OrganisationId = (typeof ${groups}.$inferSelect)["id"];`);

  if (rowCheck) {
    w.blank();
    w.doc("What `allowsRow` is asked: a permission the actor's roles already allow, and what it is for.");
    w.block("export interface IamRowQuestion<A> {", () => {
      w.line(`readonly permission: ${permission};`);
      w.line("readonly actor: A;");
      w.doc("The stored row, as it is before the change. Undefined where there is none, as on a create.");
      w.line("readonly row: unknown;");
      w.doc("The validated input: the values to insert, the change, or a command's input. Undefined where there is none.");
      w.line("readonly input: unknown;");
      w.doc("The connection the caller works on: a write's own transaction.");
      w.line("readonly db: Db;");
    });
  }

  w.blank();
  w.block("export interface IamPolicyDeps<A> {", () => {
    w.doc("Read when the caller passes no transaction, as the flat routes do not.");
    w.line("readonly db: Db;");
    w.doc("The signed-in actor's `User.id`. No answer refuses.");
    w.line("readonly userOf: (actor: A) => UserId | null | undefined | Promise<UserId | null | undefined>;");
    w.doc(
      "The id of the organisation the actor is working in: the `Group` row that names itself in",
      "`organisationId`. Where `tenancy` names that entity, pass the function you pass as `tenantOf`.",
      "With no answer, no role held in a group counts.",
    );
    w.line("readonly organisationOf: (actor: A) => OrganisationId | null | undefined | Promise<OrganisationId | null | undefined>;");
    if (rowCheck) {
      w.doc(
        "This application's own limit on one record (`api.rowCheck`, ADR-0073), kept in your own code.",
        "It is asked after a role has allowed the permission, so it can only narrow what a role gives:",
        "`true` allows the record, anything else refuses it with 403 `forbidden`. It is never asked for a",
        "list. Absent, the roles alone decide.",
      );
      w.line("readonly allowsRow?: ((question: IamRowQuestion<A>) => boolean | Promise<boolean>) | undefined;");
    }
  });

  w.blank();
  w.doc("The policy `deps.policy` of every generated service and the `policy` option of the flat routes take.");
  w.block("export interface IamPolicy<A> {", () => {
    w.line(`allows(permission: ${permission}, actor: A | undefined, row?: unknown, input?: unknown, tx?: Db): Promise<boolean>;`);
  });

  w.blank();
  w.doc(
    "Whether the actor holds a permission, read from the iam tables on every call:",
    "",
    "- a built-in role granted to the user in `UserRole` counts in every organisation;",
    "- a role granted in `GroupMemberRole` counts in the group's organisation, if it is built in or",
    "owned by that organisation, while the user's membership of the group is `active`.",
    "",
    "Anything else is refused. A read that fails throws, so the request fails and nothing is allowed.",
    ...(rowCheck
      ? [
          "`row` and `input` are what the caller acts on. With neither, the question is whether the actor may",
          "do this at all, and roles alone answer it. With either, a role must allow it and then `allowsRow`,",
          "when the application gives one.",
        ]
      : [
          "`row` and `input` are what the caller acts on, when it has them. This policy answers from roles",
          "alone; a finer limit reads them here, and no caller changes.",
        ]),
  );
  w.block("export function iamPolicy<A>(deps: IamPolicyDeps<A>): IamPolicy<A> {", () => {
    const sig = rowCheck ? "async allows(permission, actor, row, input, tx) {" : "async allows(permission, actor, _row, _input, tx) {";
    const emitBody = () => {
      w.line(`if (!${w.use("isPermission", own)}(permission) || actor === undefined || actor === null) return false;`);
      w.line("const userId = await deps.userOf(actor);");
      w.line('if (userId === undefined || userId === null || userId === "") return false;');
      w.line("const db = tx ?? deps.db;");
      if (rowCheck) {
        w.block("if (!(await holdsEverywhere(db, userId, permission))) {", () => {
          w.line("const organisationId = await deps.organisationOf(actor);");
          w.line('if (organisationId === undefined || organisationId === null || organisationId === "") return false;');
          w.line("if (!(await holdsInOrganisation(db, userId, organisationId, permission))) return false;");
        });
        w.line("if (deps.allowsRow === undefined || (row === undefined && input === undefined)) return true;");
        w.line("return (await deps.allowsRow({ permission, actor, row, input, db })) === true;");
        return;
      }
      w.line("if (await holdsEverywhere(db, userId, permission)) return true;");
      w.line("const organisationId = await deps.organisationOf(actor);");
      w.line('if (organisationId === undefined || organisationId === null || organisationId === "") return false;');
      w.line("return holdsInOrganisation(db, userId, organisationId, permission);");
    };
    w.block("return {", () => {
      if (timersGenerateOf(ctx.loadedRoot)) {
        const timed = w.use("timed", runtimeSpecifierFrom(IAM_POLICY_PATH, "timers", ctx));
        w.block(sig, () => {
          w.block(`return ${timed}(${str(model.objects.Permission.resolutionKey())}, "allows", async () => {`, emitBody, "});");
        }, "},");
      } else {
        w.block(sig, emitBody, "},");
      }
    }, "};");
  });

  w.blank();
  w.doc(
    "A role granted to the user outside any group. Only a built-in role that is not limited to a",
    "group type can be held this way: an organisation's own role is granted in one of its groups.",
  );
  w.block(`async function holdsEverywhere(db: Db, userId: UserId, permission: ${permission}): Promise<boolean> {`, () => {
    w.line("const held = await db");
    w.indented(() => {
      w.line(`.select({ key: ${permissions}.key })`);
      w.line(`.from(${userRoles})`);
      w.line(`.innerJoin(${users}, ${op("eq")}(${users}.id, ${userRoles}.userId))`);
      w.line(`.innerJoin(${roles}, ${op("eq")}(${roles}.id, ${userRoles}.roleId))`);
      w.line(`.innerJoin(${rolePermissions}, ${op("eq")}(${rolePermissions}.roleId, ${roles}.id))`);
      w.line(`.innerJoin(${permissions}, ${op("eq")}(${permissions}.id, ${rolePermissions}.permissionId))`);
      w.block(`.where(${op("and")}(`, () => {
        w.line(`${op("eq")}(${userRoles}.userId, userId),`);
        w.line(`${op("eq")}(${users}.status, "active"),`);
        w.line(`${op("isNull")}(${roles}.organisationId),`);
        w.line(`${op("isNull")}(${roles}.groupTypeId),`);
        w.line(`${op("eq")}(${permissions}.key, permission),`);
      }, "));");
    });
    w.line("return held.some((p) => p.key === permission);");
  });

  w.blank();
  w.doc(
    "A role granted to the user in a group of the organisation (the organisation's own row is one).",
    "A membership of the organisation itself that is not active ends every role held in its groups.",
  );
  w.block(`async function holdsInOrganisation(db: Db, userId: UserId, organisationId: OrganisationId, permission: ${permission}): Promise<boolean> {`, () => {
    w.line("const held = await db");
    w.indented(() => {
      w.line(`.select({ key: ${permissions}.key })`);
      w.line(`.from(${memberRoles})`);
      w.line(`.innerJoin(${users}, ${op("eq")}(${users}.id, ${memberRoles}.userId))`);
      w.line(`.innerJoin(${groups}, ${op("eq")}(${groups}.id, ${memberRoles}.groupId))`);
      w.line(`.innerJoin(${members}, ${op("and")}(${op("eq")}(${members}.userId, ${memberRoles}.userId), ${op("eq")}(${members}.groupId, ${memberRoles}.groupId)))`);
      w.line(`.innerJoin(${roles}, ${op("eq")}(${roles}.id, ${memberRoles}.roleId))`);
      w.line(`.innerJoin(${rolePermissions}, ${op("eq")}(${rolePermissions}.roleId, ${roles}.id))`);
      w.line(`.innerJoin(${permissions}, ${op("eq")}(${permissions}.id, ${rolePermissions}.permissionId))`);
      w.block(`.where(${op("and")}(`, () => {
        w.line(`${op("eq")}(${memberRoles}.userId, userId),`);
        w.line(`${op("eq")}(${users}.status, "active"),`);
        w.line(`${op("eq")}(${members}.status, "active"),`);
        w.line(`${op("eq")}(${groups}.organisationId, organisationId),`);
        w.line(`${op("or")}(${op("isNull")}(${roles}.organisationId), ${op("eq")}(${roles}.organisationId, organisationId)),`);
        w.line(`${op("or")}(${op("isNull")}(${roles}.groupTypeId), ${op("eq")}(${roles}.groupTypeId, ${groups}.groupTypeId)),`);
        w.line(`${op("eq")}(${permissions}.key, permission),`);
      }, "));");
    });
    w.line("if (!held.some((p) => p.key === permission)) return false;");
    w.line("const ended = await db");
    w.indented(() => {
      w.line(`.select({ status: ${members}.status })`);
      w.line(`.from(${members})`);
      w.line(`.where(${op("and")}(${op("eq")}(${members}.userId, userId), ${op("eq")}(${members}.groupId, organisationId), ${op("ne")}(${members}.status, "active")));`);
    });
    w.line("return ended.length === 0;");
  });

  w.blank();
  w.doc(
    "The declared permissions the permission table has no row for. A role cannot hold one of them, so",
    "every caller is refused it. Check it where the application starts or deploys: `[]` means in step.",
  );
  w.block(`export async function missingPermissions(db: Db): Promise<${permission}[]> {`, () => {
    w.line(`const rows = await db.select({ key: ${permissions}.key }).from(${permissions});`);
    w.line("const stored = new Set(rows.map((r) => r.key));");
    w.line(`return ${w.use("Permissions", own)}.filter((p) => !stored.has(p));`);
  });

  w.blank();
  w.doc(
    "Add a row for each declared permission the table lacks, and return those permissions. It grants",
    "nothing, changes no existing row and removes none, so it is safe to run on every deploy.",
  );
  w.block(`export async function seedPermissions(db: Db): Promise<${permission}[]> {`, () => {
    w.line("const missing = await missingPermissions(db);");
    // Cloudflare D1 allows 100 bound values in a statement, and a row binds at most one per column.
    w.line("// At most 100 bound values in a statement, the least a supported database allows.");
    w.line(`const batch = Math.max(1, Math.floor(100 / Object.keys(${op("getTableColumns")}(${permissions})).length));`);
    w.block("for (let i = 0; i < missing.length; i += batch) {", () => {
      const insert = `db.insert(${permissions}).values(missing.slice(i, i + batch).map((key) => ({ key })))`;
      // Two deploys may run at once: the second finds the first one's rows.
      w.line(ctx.dialect === "mysql"
        ? `await ${insert}.onDuplicateKeyUpdate({ set: { key: ${op("sql")}\`\${${permissions}.key}\` } });`
        : `await ${insert}.onConflictDoNothing();`);
    });
    w.line("return missing;");
  });
  return w.toString();
}

export interface RenderIamPolicyTestOpts {
  readonly framework: RequirementTestFramework;
  readonly harnessImport: string;
  /** The test file's path in target `self`. */
  readonly path: string;
  readonly self: ResolvedTarget;
}

/** `security/policy.test.ts`: proves the generated policy against the project's own test database. */
export function renderIamPolicyTest(model: IamPolicyModel, ctx: RenderContext, opts: RenderIamPolicyTestOpts): string {
  const w = new TsWriter();
  header(
    w,
    "Proves the generated iam policy against a real database: who is allowed, and who is refused.",
    `Adopter-owned harness (never written by this generator): ${opts.harnessImport}`,
    "export const policyHarness: PolicyHarness = { db: () => testDatabase };",
    "The tests add rows with new ids and read only those, so give them a test database, not a live one.",
  );
  const runner = TEST_RUNNER_MODULE[opts.framework];
  const [describe, expect, test, beforeAll] = ["describe", "expect", "test", "beforeAll"].map((n) => w.use(n, runner)) as [string, string, string, string];
  const uuid = w.use("randomUUID", "node:crypto");
  const eq = w.use("eq", "drizzle-orm");
  const policy = entityTargetSpecifier(opts.path, IAM_POLICY_PATH, opts.self, ctx);
  const names = entityTargetSpecifier(opts.path, IAM_PERMISSIONS_PATH, opts.self, ctx);
  const t = tablesOf(w, model, opts.path, opts.self, ctx);
  const permission = w.useType("Permission", names);
  const permissions = w.use("Permissions", names);
  const harness = w.use("policyHarness", opts.harnessImport);
  const iamPolicy = w.use("iamPolicy", policy);
  const missing = w.use("missingPermissions", policy);
  const seed = w.use("seedPermissions", policy);

  w.line(`type Db = Parameters<typeof ${seed}>[0];`);
  w.blank();
  w.doc("The rows the tests write.");
  w.block("interface Rows {", () => {
    for (const name of Object.keys(model.objects) as IamPolicyObject[]) {
      if (name !== "Permission") w.line(`${name}: typeof ${t(name)}.$inferInsert;`);
    }
  });
  w.blank();
  w.block("export interface PolicyHarness {", () => {
    w.doc("A migrated test database.");
    w.line("db(): Db | Promise<Db>;");
    w.doc("Values for required columns the project added to the library's entities.");
    w.line("readonly extra?: { readonly [K in keyof Rows]?: Partial<Rows[K]> } | undefined;");
  });
  w.blank();
  w.line(`const harness: PolicyHarness = ${harness};`);
  w.blank();
  w.block("function row<K extends keyof Rows>(entity: K, values: Partial<Rows[K]>): Rows[K] {", () => {
    w.line("return { ...harness.extra?.[entity], ...values } as Rows[K];");
  });
  w.blank();
  w.line("type Status = \"invited\" | \"active\" | \"suspended\";");
  w.line("interface Actor { readonly userId: string; readonly organisationId?: string }");
  w.line(`const asked: ${permission} = ${permissions}[0];`);
  w.blank();
  w.block(`${describe}("generated iam policy", () => {`, () => {
    w.line("let db: Db;");
    w.line("let groupTypeId: string;");
    w.blank();
    w.block(`${beforeAll}(async () => {`, () => {
      w.line("db = await harness.db();");
      w.line(`await ${seed}(db);`);
      w.line("groupTypeId = await groupType();");
    }, "});");
    w.blank();
    w.block("async function groupType(): Promise<string> {", () => {
      w.line(`const id = ${uuid}();`);
      w.line(`await db.insert(${t("GroupType")}).values(row("GroupType", { id, key: id, name: "Kind" }));`);
      w.line("return id;");
    });
    w.blank();
    w.block('async function person(status: "active" | "suspended" = "active"): Promise<string> {', () => {
      w.line(`const id = ${uuid}();`);
      w.line(`await db.insert(${t("User")}).values(row("User", { id, username: id, email: `+"`${id}@example.test`"+`, displayName: "Person", status }));`);
      w.line("return id;");
    });
    w.blank();
    w.line("/** An organisation, or a group inside `organisationId`. */");
    w.block("async function group(organisationId?: string): Promise<string> {", () => {
      w.line(`const id = ${uuid}();`);
      w.line(`await db.insert(${t("Group")}).values(row("Group", { id, groupTypeId, organisationId: organisationId ?? id, key: id, name: "Group" }));`);
      w.line("return id;");
    });
    w.blank();
    w.line("/** A role holding `holds`: built in, or the own role of `organisationId`. */");
    w.block(`async function role(organisationId: string | null, holds: readonly ${permission}[] = [asked], onlyIn: string | null = null): Promise<string> {`, () => {
      w.line(`const id = ${uuid}();`);
      w.line(`await db.insert(${t("Role")}).values(row("Role", { id, organisationId, groupTypeId: onlyIn, key: id, name: "Role" }));`);
      w.block("for (const key of holds) {", () => {
        w.line(`const [stored] = await db.select({ id: ${t("Permission")}.id }).from(${t("Permission")}).where(${eq}(${t("Permission")}.key, key));`);
        w.line("if (stored === undefined) throw new Error(`no row for permission ${key}`);");
        w.line(`await db.insert(${t("RolePermission")}).values(row("RolePermission", { roleId: id, permissionId: stored.id }));`);
      });
      w.line("return id;");
    });
    w.blank();
    w.block('async function join(userId: string, groupId: string, status: Status = "active"): Promise<void> {', () => {
      w.line(`await db.insert(${t("GroupMember")}).values(row("GroupMember", { userId, groupId, status }));`);
    });
    w.blank();
    w.block("async function grant(userId: string, groupId: string, roleId: string): Promise<void> {", () => {
      w.line(`await db.insert(${t("GroupMemberRole")}).values(row("GroupMemberRole", { userId, groupId, roleId }));`);
    });
    w.blank();
    w.block("async function grantEverywhere(userId: string, roleId: string): Promise<void> {", () => {
      w.line(`await db.insert(${t("UserRole")}).values(row("UserRole", { userId, roleId }));`);
    });
    w.blank();
    w.block(`function allows(actor: Actor | undefined, permission: ${permission} = asked, on: Db = db): Promise<boolean> {`, () => {
      w.line(`const policy = ${iamPolicy}<Actor>({ db: on, userOf: (a) => a.userId, organisationOf: (a) => a.organisationId });`);
      w.line("return policy.allows(permission, actor);");
    });
    if (rowCheckOn(ctx.loadedRoot)) {
      w.blank();
      w.line("/** The answer about one record, for an application whose `allowsRow` lets an actor act on its own. */");
      w.block("function allowsRecord(actor: Actor, row: unknown, input?: unknown): Promise<boolean> {", () => {
        w.block(`const policy = ${iamPolicy}<Actor>({`, () => {
          w.line("db,");
          w.line("userOf: (a) => a.userId,");
          w.line("organisationOf: (a) => a.organisationId,");
          w.line("allowsRow: (q) => ((q.row ?? q.input) as { ownerId?: string }).ownerId === q.actor.userId,");
        }, "});");
        w.line("return policy.allows(asked, actor, row, input);");
      });
    }
    const check = (name: string, body: readonly string[]): void => {
      w.blank();
      w.block(`${test}(${str(name)}, async () => {`, () => {
        for (const l of body) {
          if (l === "}") w.close(l);
          else if (l.endsWith("{")) w.open(l);
          else w.line(l);
        }
      }, "});");
    };
    const refused = "expect(await allows({ userId, organisationId })).toBe(false);";
    const allowed = "expect(await allows({ userId, organisationId })).toBe(true);";
    const member = ["const userId = await person();", "const organisationId = await group();"];
    check("every declared permission has a row, and seeding again adds none", [
      `${expect}(await ${missing}(db)).toEqual([]);`,
      `${expect}(await ${seed}(db)).toEqual([]);`,
    ]);
    check("a role that holds the permission allows it, and one without it does not", [
      ...member,
      "await join(userId, organisationId);",
      "await grant(userId, organisationId, await role(null, []));",
      refused,
      "await grant(userId, organisationId, await role(null));",
      allowed,
    ]);
    check("a role allows the permissions it holds and no other", [
      ...member,
      "await join(userId, organisationId);",
      "await grant(userId, organisationId, await role(null));",
      `for (const p of ${permissions}) expect(await allows({ userId, organisationId }, p)).toBe(p === asked);`,
    ]);
    if (rowCheckOn(ctx.loadedRoot)) {
      check("the application's row limit narrows what a role allows, and never widens it", [
        ...member,
        "const actor = { userId, organisationId };",
        "expect(await allowsRecord(actor, { ownerId: userId })).toBe(false);",
        "await join(userId, organisationId);",
        "await grant(userId, organisationId, await role(null));",
        "expect(await allowsRecord(actor, undefined)).toBe(true);",
        "expect(await allowsRecord(actor, { ownerId: userId })).toBe(true);",
        'expect(await allowsRecord(actor, { ownerId: "another" })).toBe(false);',
        "expect(await allowsRecord(actor, undefined, { ownerId: userId })).toBe(true);",
        'expect(await allowsRecord(actor, undefined, { ownerId: "another" })).toBe(false);',
      ]);
    }
    check("an organisation's own role counts the same as a built-in one", [
      ...member,
      "await join(userId, organisationId);",
      "await grant(userId, organisationId, await role(organisationId));",
      allowed,
    ]);
    check("a role held in a group counts in that group's organisation only", [
      ...member,
      "const team = await group(organisationId);",
      "await join(userId, team);",
      "await grant(userId, team, await role(organisationId));",
      allowed,
      "expect(await allows({ userId, organisationId: await group() })).toBe(false);",
    ]);
    check("another organisation's role never counts, even when a row links it here", [
      ...member,
      "await join(userId, organisationId);",
      "await grant(userId, organisationId, await role(await group()));",
      refused,
    ]);
    check("a role granted in another organisation grants nothing here", [
      ...member,
      "const other = await group();",
      "await join(userId, organisationId);",
      "await join(userId, other);",
      "await grant(userId, other, await role(null));",
      refused,
      "expect(await allows({ userId, organisationId: other })).toBe(true);",
    ]);
    check("a membership that is missing or not active grants nothing", [
      "const organisationId = await group();",
      "const roleId = await role(null);",
      "const stranger = await person();",
      "await grant(stranger, organisationId, roleId);",
      "expect(await allows({ userId: stranger, organisationId })).toBe(false);",
      "for (const groupId of [organisationId, await group(organisationId)]) {",
      'for (const status of ["invited", "suspended"] as const) {',
      "const userId = await person();",
      "await join(userId, groupId, status);",
      "await grant(userId, groupId, roleId);",
      refused,
      "}",
      "}",
    ]);
    check("an ended membership of the organisation ends the roles held in its groups", [
      ...member,
      "const team = await group(organisationId);",
      'await join(userId, organisationId, "suspended");',
      "await join(userId, team);",
      "await grant(userId, team, await role(null));",
      refused,
    ]);
    check("a user who is not active is refused", [
      'const userId = await person("suspended");',
      "const organisationId = await group();",
      "await join(userId, organisationId);",
      "await grant(userId, organisationId, await role(null));",
      "await grantEverywhere(userId, await role(null));",
      refused,
    ]);
    check("a role limited to one kind of group counts in no other kind", [
      ...member,
      "await join(userId, organisationId);",
      "await grant(userId, organisationId, await role(null, [asked], await groupType()));",
      refused,
      "await grant(userId, organisationId, await role(null, [asked], groupTypeId));",
      allowed,
    ]);
    check("a built-in role granted outside any group counts everywhere, and an organisation's own role does not", [
      ...member,
      "await grantEverywhere(userId, await role(organisationId));",
      "await grantEverywhere(userId, await role(null, [asked], groupTypeId));",
      refused,
      "await grantEverywhere(userId, await role(null));",
      allowed,
      "expect(await allows({ userId })).toBe(true);",
    ]);
    check("an unknown permission, no actor, an unknown user and no organisation are refused", [
      ...member,
      "await join(userId, organisationId);",
      "await grant(userId, organisationId, await role(null));",
      allowed,
      `expect(await allows({ userId, organisationId }, "no.such.permission" as ${permission})).toBe(false);`,
      "expect(await allows(undefined)).toBe(false);",
      `expect(await allows({ userId: ${uuid}(), organisationId })).toBe(false);`,
      'expect(await allows({ userId: "", organisationId })).toBe(false);',
      "expect(await allows({ userId })).toBe(false);",
    ]);
    check("a read that fails fails the request and allows nothing", [
      'const broken = { select: () => { throw new Error("read failed"); } } as unknown as Db;',
      `await ${expect}(allows({ userId: ${uuid}(), organisationId: ${uuid}() }, asked, broken)).rejects.toThrow("read failed");`,
    ]);
  }, "});");
  return w.toString();
}
