// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/iam-policy.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { iamPolicyFile } from "./codegen/generators/iam-policy.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; use `node:` builtins instead.
// targets:       the emit step. Edit `renderIamPolicy` to change how the question is answered (a
//                role held in a parent group, a finer limit that reads the row); keep
//                `iamPolicyModelOf`, so the permission list still comes from the model.
// use-when:      the project uses the `iam` library with its tables (`iam/db`), and its generated
//                services or guarded routes ask "may this actor do this".
// emits:         <target>/security/permissions.ts (every permission of the model, as constants)
//                and <target>/security/policy.ts (`iamPolicy`, `seedPermissions`,
//                `missingPermissions`). A model that asks about no permission gets no file.
// customize:     swap either renderer for your own; keep the walk.
// composes-with: entity.ts (its tables are what the policy reads), service.ts and the routes
//                generators (they ask the policy), security-tests.ts (writes the policy's tests
//                when this generator is in the run).
import {
  IAM_PERMISSIONS_PATH,
  IAM_POLICY_PATH,
  IAM_POLICY_STABLE_NAME,
  iamPolicyModelOf,
  iamPolicyRenderContext,
  type EmittedFile,
  type GenContext,
  type Generator,
} from "@metaobjectsdev/codegen-ts/engine";
import { renderIamPermissions, renderIamPolicy } from "../templates/iam-policy.js";

export interface IamPolicyFileOpts {
  /** Named output target. It must be the target the entity modules go to, whose tables the policy reads. */
  target?: string;
}

/**
 * The policy the generated services and routes ask, answered from the `iam` library's tables
 * (`iam/db`), and the list of every permission the model asks about.
 */
export function iamPolicyFile(opts: IamPolicyFileOpts = {}): Generator {
  const generator: Generator = {
    name: IAM_POLICY_STABLE_NAME,
    generate: (ctx: GenContext): EmittedFile[] => {
      const model = iamPolicyModelOf(ctx.loadedRoot, ctx.entityModuleCovers);
      if (model === undefined) {
        ctx.warn?.(`${IAM_POLICY_STABLE_NAME}: the model asks about no permission, so no policy is written. Set "api": { "guard": "required" } or declare a @permission.`);
        return [];
      }
      const rc = iamPolicyRenderContext(ctx);
      return [
        { path: IAM_PERMISSIONS_PATH, content: renderIamPermissions(model) },
        { path: IAM_POLICY_PATH, content: renderIamPolicy(model, rc) },
      ];
    },
  };
  if (opts.target !== undefined) generator.target = opts.target;
  return generator;
}
