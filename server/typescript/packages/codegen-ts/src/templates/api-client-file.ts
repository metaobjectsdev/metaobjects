// The API client: one typed `fetch` client per `api.operational`, over the routes the service
// serves (ADR-0066 §1, ADR-0067 layer 5 seen from the caller's side).
//
//   <pkg>/client/<Api>Client.ts — `<Api>Client`, its options, and `create<Api>Client`
//
// Each method calls one declared operation at the method and path `service-routes` mounts it on,
// with the same key, input and list query, and answers a typed result: the operation's output, or
// its error body, whose code is one the shell, the REST contract or the operation's `@errors` may
// answer. The shapes are the contract types' (`<pkg>/operations.contract.ts` and each entity's
// contract module); the file imports nothing else, so a caller needs no MetaObjects package.
//
// Where the API lives and the key a caller presents are deployment facts: the base URL is read
// from the variable the names contract gives the API's address (`<API>_ADDRESS`), and, when a
// `grant.api` gives a role the API, the bearer token from the variable that holds the key its
// `@credential` names (`<API>_CREDENTIAL`). Options passed to the factory win over both.

import { GENERATED_EDIT_NOTE, GENERATED_HEADER } from "../constants.js";
import type { RenderContext } from "../render-context.js";
import { contractObjectPath, contractOperationsPath, contractSpecifier } from "../contract-walk.js";
import { toPascalCase } from "../naming.js";
import { DEFAULT_OUTPUT_LAYOUT } from "../import-path.js";
import {
  apiClientFactoryName,
  apiClientPath,
  apiClientTypeName,
  type ApiClientModel,
  type ServiceOperation,
} from "../service-walk.js";
import { TsWriter, str } from "../writer/ts-writer.js";
import { CodegenError } from "../errors.js";

/** One emitted client file. */
export interface ApiClientFile {
  readonly path: string;
  readonly content: string;
}

/** A path segment the router fills from the request (`:id`), as the service walk writes a path. */
const PATH_PARAM = /:([A-Za-z_][A-Za-z0-9_]*)/g;

/** A static part of a path, safe inside a template literal. */
function literalPart(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");
}

/** A command whose `@outputRef` is its target answers the target's row, as the routes map it to the wire. */
function outputIsTargetRow(op: ServiceOperation): boolean {
  return op.kind === "command" && !op.many && op.target !== undefined && op.output === op.target.obj;
}

/** Whether the caller sends an input: the operation declares one, and it holds more than the key the path carries. */
function hasCallerInput(op: ServiceOperation): boolean {
  if (op.input === undefined) return false;
  if (op.inputKeyField === undefined) return true;
  // ADR-0039: resolving, so a member the input inherits counts.
  return op.input.fields().some((f) => f.name !== op.inputKeyField);
}

/** The full route of `op`, as a TypeScript expression: a string literal, or a template literal filling the key. */
function routeExpr(op: ServiceOperation, apiPrefix: string, apiName: string): string {
  const route = `${apiPrefix}${op.path}`;
  const params = [...route.matchAll(PATH_PARAM)];
  if (params.length === 0) return str(route);
  if (!op.keyed) {
    throw new CodegenError(
      `api-client: operation ${op.name} of API ${apiName} is bound to ${op.method} ${route}, whose path names :${params[0]![1]}, but it addresses no row by key, so the client has nothing to fill it with. Bind it to a path with no parameter, or give it a target it addresses by key.`,
    );
  }
  let out = "";
  let at = 0;
  for (const m of params) {
    out += literalPart(route.slice(at, m.index));
    out += "${encodeURIComponent(String(id))}";
    at = m.index + m[0].length;
  }
  return `\`${out}${literalPart(route.slice(at))}\``;
}

/** The text of API `client`'s client module. */
export function renderApiClient(client: ApiClientModel, ctx: RenderContext): ApiClientFile {
  const path = apiClientPath(client.package, client.name);
  const layout = ctx.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
  const operations = contractSpecifier(path, contractOperationsPath(client.package), ctx.extStyle);
  const type = apiClientTypeName(client.name);
  const factory = apiClientFactoryName(client.name);
  const resultType = `${type}Result`;
  const optionsType = `${type}Options`;
  const callOptions = `${type}CallOptions`;
  const errorClass = `${type}Error`;
  const listQuery = `${type}ListQuery`;
  const anyMany = client.operations.some((op) => op.kind === "query" && op.many);
  const prefix = ctx.apiPrefix ?? "";

  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${client.api.resolutionKey()} — API client over the REST routes of its operations`,
  );

  // What each method takes and answers, resolved once so the interface and the factory agree.
  const methods = client.operations.map((op) => {
    const stem = toPascalCase(op.name);
    const params: string[] = [];
    const args: string[] = [];
    if (op.keyed) {
      params.push("id: number | string");
      args.push("id");
    }
    const sendsInput = hasCallerInput(op);
    if (sendsInput) {
      const t = w.useType(`${stem}Input`, operations);
      const keyJsonName = op.inputKeyField === undefined
        ? undefined
        : (op.input?.findField(op.inputKeyField)?.effectiveJsonName ?? op.inputKeyField);
      params.push(`input: ${keyJsonName === undefined ? t : `Omit<${t}, ${str(keyJsonName)}>`}`);
      args.push("input");
    }
    const many = op.kind === "query" && op.many;
    if (many) {
      params.push(`query?: ${listQuery}`);
      args.push("query");
    }
    params.push(`opts?: ${callOptions}`);
    args.push("opts");
    let output: string;
    if (outputIsTargetRow(op)) {
      const target = op.target!.obj;
      output = w.useType(target.name, contractSpecifier(path, contractObjectPath(layout, target), ctx.extStyle));
    } else if (op.output !== undefined) {
      output = w.useType(`${stem}Output`, operations);
    } else {
      output = op.kind === "query" ? "unknown" : "void";
    }
    const error = w.useType(`${stem}Error`, operations);
    // GET and DELETE carry the input in the query string, as the routes read it; the rest in the body.
    const inQuery = op.method === "GET" || op.method === "DELETE";
    const queryArg = [...(sendsInput && inQuery ? ["...input"] : []), ...(many ? ["...query"] : [])];
    const call = [
      str(op.method),
      routeExpr(op, prefix, client.name),
      queryArg.length === 0 ? "undefined" : `{ ${queryArg.join(", ")} }`,
      sendsInput && !inQuery ? "input" : "undefined",
      "opts",
    ];
    return { op, params, args, output, error, call };
  });

  w.doc(
    "What a call answers: the operation's output, or the error body it was refused with. The error's",
    "`error` is a code the shell, the REST contract or the operation's `@errors` may answer.",
  );
  w.block(`export type ${resultType}<T, E> =`, () => {
    w.line("| { readonly ok: true; readonly status: number; readonly value: T }");
    w.line("| { readonly ok: false; readonly status: number; readonly error: E };");
  }, "");
  w.blank();

  const credentials = client.credentials.length === 0 ? "" : ` The credentials the model declares for it: ${client.credentials.join(", ")}.`;
  w.doc(`How the client reaches API ${client.name}.`);
  w.block(`export interface ${optionsType} {`, () => {
    w.doc(
      `Where the API lives: its origin, before the routes' prefix${prefix === "" ? "" : ` (\`${prefix}\`)`}.`,
      `Absent: the \`${client.addressVariable}\` variable, which the names contract gives the API's address.`,
    );
    w.line("readonly baseUrl?: string;");
    if (client.bearer) {
      w.doc(
        "The key the caller presents, sent as `Authorization: Bearer <key>`. Absent: the",
        `\`${client.credentialVariable}\` variable, which holds the key its \`grant.api\` presents.${credentials}`,
      );
    } else {
      w.doc("A key to send as `Authorization: Bearer <key>`. No `grant.api` gives a role this API, so absent, none is sent.");
    }
    w.line("readonly token?: string | (() => string | undefined | Promise<string | undefined>);");
    w.doc("Headers every call sends, such as the caller's own authentication.");
    w.line("readonly headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);");
    w.doc("The `fetch` the client calls. Absent: the global one.");
    w.line("readonly fetch?: typeof fetch;");
  });
  w.blank();

  w.doc("What one call may add.");
  w.block(`export interface ${callOptions} {`, () => {
    w.line("readonly headers?: Record<string, string>;");
    w.line("readonly signal?: AbortSignal;");
  });
  w.blank();

  if (anyMany) {
    w.doc(
      "The list query a `@many` query takes, as the list routes take it: `filter[<field>][<op>]`, `sort`,",
      "`limit` and `offset`. The operation's body decides which it honours.",
    );
    w.line(`export type ${listQuery} = Record<string, string | number | boolean | readonly (string | number | boolean)[]>;`);
    w.blank();
  }

  w.doc("A response the contract does not describe: a body that is not an error body, or not JSON.");
  w.block(`export class ${errorClass} extends Error {`, () => {
    w.block("constructor(", () => {
      w.line("readonly status: number,");
      w.line("readonly body: string,");
    }, ") {");
    w.indented(() => {
      w.line(`super(\`${client.name} answered \${status} with a body the contract does not describe\`);`);
      w.line(`this.name = ${str(errorClass)};`);
    });
    w.line("}");
  });
  w.blank();

  w.doc(`The operations of API ${client.name}, one method each, at the routes the service serves.`);
  w.block(`export interface ${type} {`, () => {
    for (const m of methods) {
      const keyed = m.op.keyed ? `, keyed by \`${m.op.target!.keyField}\`` : "";
      w.doc(`\`${m.op.name}\` (${m.op.kind}): ${m.op.method} ${prefix}${m.op.path}${keyed}.`);
      w.line(`${m.op.name}(${m.params.join(", ")}): Promise<${resultType}<${m.output}, ${m.error}>>;`);
    }
  });
  w.blank();

  w.doc("A variable of the process, where there is one (Node, Bun); absent elsewhere.");
  w.block("function variable(name: string): string | undefined {", () => {
    w.line("const g = globalThis as { process?: { env?: Record<string, string | undefined> } };");
    w.line("return g.process?.env?.[name];");
  });
  w.blank();

  w.doc("An error body: an object whose `error` is a string.");
  w.block("function isErrorBody(body: unknown): boolean {", () => {
    w.line(`return typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string";`);
  });
  w.blank();

  w.doc(
    `Build a client of API ${client.name}. It refuses to build with no address: pass \`baseUrl\`, or set`,
    `\`${client.addressVariable}\`.`,
  );
  w.block(`export function ${factory}(options: ${optionsType} = {}): ${type} {`, () => {
    w.line(`const baseUrl = (options.baseUrl ?? variable(${str(client.addressVariable)}))?.replace(/\\/+$/, "");`);
    w.line(`if (baseUrl === undefined || baseUrl === "") throw new Error(${str(`${type}: no address. Pass baseUrl, or set ${client.addressVariable}.`)});`);
    w.line("const doFetch = options.fetch ?? globalThis.fetch;");
    w.blank();
    w.block("async function token(): Promise<string | undefined> {", () => {
      w.line(`if (typeof options.token === "function") return options.token();`);
      w.line(client.bearer ? `return options.token ?? variable(${str(client.credentialVariable)});` : "return options.token;");
    });
    w.blank();
    w.block(
      `async function call<T, E>(method: string, route: string, query: Record<string, unknown> | undefined, body: unknown, opts: ${callOptions} | undefined): Promise<${resultType}<T, E>> {`,
      () => {
        w.line("const search = new URLSearchParams();");
        w.block("for (const [k, v] of Object.entries(query ?? {})) {", () => {
          w.line("if (v === undefined || v === null) continue;");
          w.line(`for (const item of Array.isArray(v) ? v : [v]) search.append(k, typeof item === "object" ? JSON.stringify(item) : String(item));`);
        });
        w.line(`const own = typeof options.headers === "function" ? await options.headers() : options.headers;`);
        w.line(`const headers: Record<string, string> = { accept: "application/json" };`);
        w.line("const key = await token();");
        w.line(`if (key !== undefined && key !== "") headers["authorization"] = \`Bearer \${key}\`;`);
        w.line(`if (body !== undefined) headers["content-type"] = "application/json";`);
        w.line("for (const [k, v] of [...Object.entries(own ?? {}), ...Object.entries(opts?.headers ?? {})]) headers[k.toLowerCase()] = v;");
        w.line("const qs = search.toString();");
        w.block(`const response = await doFetch(\`\${baseUrl}\${route}\${qs === "" ? "" : \`?\${qs}\`}\`, {`, () => {
          w.line("method,");
          w.line("headers,");
          w.line("...(body !== undefined ? { body: JSON.stringify(body) } : {}),");
          w.line("...(opts?.signal !== undefined ? { signal: opts.signal } : {}),");
        }, "});");
        w.line("const text = await response.text();");
        w.line("let parsed: unknown;");
        w.block("try {", () => {
          w.line(`parsed = text === "" ? undefined : JSON.parse(text);`);
        }, "} catch {");
        w.indented(() => w.line(`throw new ${errorClass}(response.status, text);`));
        w.line("}");
        w.line("if (response.ok) return { ok: true, status: response.status, value: parsed as T };");
        w.line("if (isErrorBody(parsed)) return { ok: false, status: response.status, error: parsed as E };");
        w.line(`throw new ${errorClass}(response.status, text);`);
      },
    );
    w.blank();
    w.block("return {", () => {
      for (const m of methods) {
        w.line(`${m.op.name}: (${m.args.join(", ")}) => call(${m.call.join(", ")}),`);
      }
    }, "};");
  });
  return { path, content: w.toString() };
}
