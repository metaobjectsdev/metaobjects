import {
  AUDIT_ENTRY_PATH,
  AUDIT_EVENTS_STABLE_NAME,
  auditEventsModelOf,
  auditEventsRenderContext,
  type AuditEventsOpts,
} from "../audit-events-walk.js";
import type { EmittedFile, GenContext, Generator } from "../generator.js";
import { renderAuditEntry, renderAuditEvents } from "../templates/audit-events.js";

export interface AuditEventsFileOpts extends AuditEventsOpts {
  /** Where the emitted files import `@metaobjectsdev/runtime-ts/service` from. Absent: the package. */
  runtimeImport?: string;
  /** Named output target. It must be the entity module's target. */
  target?: string;
}

/**
 * The write hook that records who changed what, in the `audit` library's table (`audit/db`): one
 * `audit<Pkg>Events(options, own?)` for each package whose generated service writes something, to
 * pass as the service's `events`. Built-in twin of `src/reference/audit-events.ts`.
 */
export function auditEvents(opts: AuditEventsFileOpts = {}): Generator {
  const generator: Generator = {
    name: AUDIT_EVENTS_STABLE_NAME,
    // The whole model: a row is owed for every write a service makes, so `meta gen <Entity>`
    // does not narrow it.
    generate: (ctx: GenContext): EmittedFile[] => {
      const model = auditEventsModelOf(ctx, opts);
      if (model.packages.length === 0) {
        ctx.warn?.(`${AUDIT_EVENTS_STABLE_NAME}: no service in this run writes anything, so there is no write to audit and no file is written.`);
        return [];
      }
      const rc = auditEventsRenderContext(ctx, opts.runtimeImport);
      return [
        { path: AUDIT_ENTRY_PATH, content: renderAuditEntry(model, rc) },
        ...model.packages.map((pkg) => ({ path: pkg.path, content: renderAuditEvents(pkg, model, rc) })),
      ];
    },
  };
  if (opts.target !== undefined) generator.target = opts.target;
  return generator;
}
