- **agent skills: the facts several skills state now come from one source.** Each skill keeps its
  own job, steps and report format; port capabilities, the requirement rules and the per-port
  commands are written into the pages from `agent-context/shared/`. A capability list
  (`shared/capabilities.yaml`) takes each row's ports from the generator registry
  (`fixtures/generator-registry-conformance/registry.json`) or the type registry, and names the
  evidence for the few behaviours a registry cannot show; every registered subtype and generator
  must be in a row. From it the build writes the audit checklist, the port-gaps table and each
  port page's gaps, and the fit assessment's per-port table and release line. The three
  requirements pages share one rules text, which must name exactly the requirement codes the code
  raises; the verify and codegen skills share one command table per port; the always-on file says
  which of the stack's ports generate a business-rules service. `bun
  server/typescript/packages/sdk/scripts/build-agent-context-shared.ts --check` (the `skills share
  one source` gate) fails on a stale block, and on hand-written skill text that names a capability
  with a port status the list does not confirm, unless `shared/claim-allowlist.yaml` gives a
  reason. Corrected on the way, from the registries and the code: Rust's generators (it ships
  `service`, `repository` and `service-routes`, and not `report-export` or `requirement-tests`),
  business rules (TypeScript and Rust generate the service), the list surface (`?search=`,
  `filter[or]`) in TypeScript, C# and Rust, the OpenAPI and JSON Schema generators (stock since
  1.3.0), the version lines (`1.x` and `8.x`), Python's `verify --templates`, MySQL (TypeScript
  codegen; TypeScript, Java and Python runtimes), D1 (`sqlite` in codegen, `d1` in `meta migrate`),
  the hash manifest deciding overwrites in every port with only TypeScript three-way merging, the
  Java `entity` generator, the TypeScript verify step (a bare `npx meta verify`), and the
  requirement rules (levels may be skipped; both implementer checks fire on `live` and
  `partial`). The `api.*`, `operation.*` and `transition.*` descriptions no longer say "no shell
  is generated yet", which `meta types` printed while TypeScript and Rust generate one; the
  embedded copies in every port and `expected-registry.json` follow. Prose only:
  `metamodelVersion` does not move.
