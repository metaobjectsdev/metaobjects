// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/audit-events.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { auditEvents } from "./codegen/generators/audit-events.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; use `node:` builtins instead.
// targets:       the emit step. Edit `renderAuditEntry` to change what a row says; keep
//                `auditEventsModelOf`, so a credential still never reaches a row and an audit
//                table generated code could change is still refused.
// use-when:      the project uses the `audit` library with its table (`audit/db`), and wants each
//                write of its generated services recorded with it.
// emits:         audit/entry.ts (the options and the insert) and <pkg path>/audit/events.ts for
//                each package whose service writes something (`audit<Pkg>Events`, passed as the
//                service's `events`).
// runtime:       the emitted files import one type from the store mechanics (`service/` of
//                @metaobjectsdev/runtime-ts), from the copy `meta eject` placed in
//                `codegen/runtime/`, as the service does.
// customize:     name the fields to leave out with `omit`; swap either renderer.
// composes-with: entity.ts (the audit table) and service.ts (the write hook), both required in the
//                same target. Leave the audit table out of service.ts with its `filter`.
import {
  AUDIT_ENTRY_PATH,
  AUDIT_EVENTS_STABLE_NAME,
  auditEventsModelOf,
  auditEventsRenderContext,
  ownedRuntimeImport,
  type AuditEventsOpts,
  type EmittedFile,
  type GenContext,
  type Generator,
} from "@metaobjectsdev/codegen-ts/engine";
import { renderAuditEntry, renderAuditEvents } from "../templates/audit-events.js";

export interface AuditEventsFileOpts extends AuditEventsOpts {
  /**
   * Where the emitted files import the store mechanics from. Absent: the copy `meta eject`
   * placed in `codegen/runtime/`. `"@metaobjectsdev/runtime-ts"` imports the package instead.
   */
  runtimeImport?: string;
  /** Named output target. It must be the entity module's target. */
  target?: string;
}

/**
 * The write hook that records who changed what, in the `audit` library's table (`audit/db`): one
 * `audit<Pkg>Events(options, own?)` for each package whose generated service writes something, to
 * pass as the service's `events`.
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
      const runtimeImport =
        opts.runtimeImport ?? (ctx.renderContext && ownedRuntimeImport(ctx.projectRoot ?? ".", ctx.renderContext.selfTarget.outDir));
      const rc = auditEventsRenderContext(ctx, runtimeImport);
      return [
        { path: AUDIT_ENTRY_PATH, content: renderAuditEntry(model, rc) },
        ...model.packages.map((pkg) => ({ path: pkg.path, content: renderAuditEvents(pkg, model, rc) })),
      ];
    },
  };
  if (opts.target !== undefined) generator.target = opts.target;
  return generator;
}
