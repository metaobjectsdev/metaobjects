import type { EmittedFile, GenContext, Generator } from "../generator.js";
import {
  IAM_PERMISSIONS_PATH,
  IAM_POLICY_PATH,
  IAM_POLICY_STABLE_NAME,
  iamPolicyModelOf,
  iamPolicyRenderContext,
} from "../iam-policy-walk.js";
import { renderIamPermissions, renderIamPolicy } from "../templates/iam-policy.js";

export interface IamPolicyFileOpts {
  /** Named output target. It must be the target the entity modules go to, whose tables the policy reads. */
  target?: string;
}

/**
 * The policy the generated services and routes ask, answered from the `iam` library's tables
 * (`iam/db`), and the list of every permission the model asks about. Built-in twin of
 * `src/reference/iam-policy.ts`.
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
