/**
 * Transport and `/_meta` + `/_served` loader for the workshop example.
 * All model reading, grids, forms, and records come from `@metaobjectsdev/{runtime-web,react,tanstack}`.
 */
import { loadMetaModel, type EntityFetcher, type MetaModelRead, type MetaRead } from "@metaobjectsdev/runtime-web";
import { SERVED_ROUTE_PATH, type ServedInfo } from "../served";

export type Row = Record<string, unknown>;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
  ) {
    super(`The server answered ${status}: ${JSON.stringify(body)}`);
    this.name = "ApiError";
  }
}

export const jsonFetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path, {
    ...init,
    headers: { ...(init?.body !== undefined ? { "content-type": "application/json" } : {}), ...init?.headers },
  });
  const text = await response.text();
  const body: unknown = text === "" ? undefined : JSON.parse(text);
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
};

export interface ServedModel {
  readonly model: MetaModelRead;
  readonly revision: number;
  readonly maxLimit: number;
  readonly entities: readonly MetaRead[];
}

export async function loadServedModel(fetcher: EntityFetcher): Promise<ServedModel> {
  const [document, served] = await Promise.all([fetcher<unknown>("/_meta"), fetcher<ServedInfo>(SERVED_ROUTE_PATH)]);
  const model = loadMetaModel(document);
  const servedNames = new Set(Object.keys(served.collections));
  const entities = model.objects().filter((o) => servedNames.has(o.name));
  return { model, revision: served.revision, maxLimit: served.pagination?.maxLimit ?? 1000, entities };
}

export async function servedRevision(fetcher: EntityFetcher): Promise<number> {
  return (await fetcher<ServedInfo>(SERVED_ROUTE_PATH)).revision;
}

export function describeError(error: unknown): string {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : String(error);
  const body = error.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return `The server answered ${error.status}.`;
  const rec = body as Record<string, unknown>;
  const allowed = Array.isArray(rec["allowed"]) ? ` Allowed: ${rec["allowed"].join(", ")}.` : "";
  const detail = Object.entries(rec)
    .filter(([k, v]) => k !== "error" && k !== "allowed" && k !== "issues" && typeof v !== "object")
    .map(([k, v]) => `${k} ${String(v)}`)
    .join(", ");
  return `${String(rec["error"])}${detail === "" ? "" : ` (${detail})`}.${allowed}`;
}
