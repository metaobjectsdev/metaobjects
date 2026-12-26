// The five states every screen part reports: reading, ready, gone, refused, failed.
//
// Built from the fetcher's answer (either an async fetcher Promise or a query hook's
// `{ data, isLoading, error }`) so every part draws the same five states consistently.

export const NO_FETCHER_MESSAGE = "No fetcher is configured: mount <ScreensProvider> or <EntityFetcherProvider>.";

/** The closed list of screen part states (§7.4, §7.7). */
export const PART_STATES = ["reading", "ready", "gone", "refused", "failed"] as const;

/** Discriminant of {@link PartState}. */
export type PartStatus = (typeof PART_STATES)[number];

/** Why a server or policy refused a request (4xx other than 404). */
export type PartRefusalReason =
  | "unauthenticated"
  | "forbidden"
  | "method_not_allowed"
  | "conflict"
  | "validation";

/** One field- or record-level validation issue from a 400 validation answer. */
export interface PartValidationIssue {
  readonly path?: readonly (string | number)[] | undefined;
  readonly message: string;
  readonly code?: string | undefined;
}

/** One typed value representing the five states every screen part reports. */
export type PartState<T> =
  | { readonly status: "reading"; readonly data?: T | undefined }
  | { readonly status: "ready"; readonly data: T }
  | {
      readonly status: "gone";
      readonly code?: string | undefined;
      readonly message?: string | undefined;
    }
  | {
      readonly status: "refused";
      readonly reason: PartRefusalReason;
      readonly code?: string | undefined;
      readonly message?: string | undefined;
      readonly issues?: readonly PartValidationIssue[] | undefined;
      readonly httpStatus?: number | undefined;
    }
  | {
      readonly status: "failed";
      readonly error: Error;
      readonly code?: string | undefined;
      readonly message: string;
      readonly httpStatus?: number | undefined;
    };

/** The error half of {@link PartState} (when a request ended without data). */
export type PartErrorState = Extract<PartState<never>, { status: "gone" | "refused" | "failed" }>;

/** Input accepted by {@link partStateFromResult} (matches React Query / fetcher hook outputs). */
export interface FetchResultLike<T> {
  readonly data?: T | undefined;
  readonly isLoading?: boolean | undefined;
  readonly error?: unknown;
}

interface ExtractedErrorInfo {
  status?: number | undefined;
  code?: string | undefined;
  message: string;
  issues?: readonly PartValidationIssue[] | undefined;
  error: Error;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;
}

function parseIssues(raw: unknown): readonly PartValidationIssue[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PartValidationIssue[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec || typeof rec.message !== "string") continue;
    const path = Array.isArray(rec.path)
      ? rec.path.filter((p): p is string | number => typeof p === "string" || typeof p === "number")
      : undefined;
    const code = typeof rec.code === "string" ? rec.code : undefined;
    out.push({
      message: rec.message,
      ...(path !== undefined ? { path } : {}),
      ...(code !== undefined ? { code } : {}),
    });
  }
  return out;
}

function extractErrorInfo(raw: unknown): ExtractedErrorInfo {
  const err = raw instanceof Error ? raw : new Error(typeof raw === "string" ? raw : "Request failed");
  const rec = asRecord(raw);
  const response = asRecord(rec?.response);
  const body = asRecord(rec?.body) ?? asRecord(rec?.data);

  const rawStatus = rec?.status ?? rec?.statusCode ?? response?.status;
  const status = typeof rawStatus === "number" ? rawStatus : undefined;

  const rawCode = rec?.code ?? body?.error ?? body?.code;
  const code = typeof rawCode === "string" ? rawCode : undefined;

  const rawMsg =
    (typeof body?.message === "string" && body.message !== "" ? body.message : undefined) ??
    (typeof rec?.message === "string" && rec.message !== "" ? rec.message : undefined) ??
    (typeof rec?.statusText === "string" && rec.statusText !== "" ? rec.statusText : undefined) ??
    err.message;

  const issues = parseIssues(rec?.issues ?? body?.issues);

  return { status, code, message: rawMsg, issues, error: err };
}

/**
 * Classify a thrown error from an `EntityFetcher` into `gone`, `refused`, or `failed`.
 * Follows the MetaObjects REST API contract (`docs/features/api-contract.md`).
 */
export function partStateFromError(raw: unknown): PartErrorState {
  const info = extractErrorInfo(raw);
  const { status, code, message, issues, error } = info;

  if (status === 404 || code === "not_found") {
    return {
      status: "gone",
      ...(code !== undefined ? { code } : { code: "not_found" }),
      ...(message ? { message } : {}),
    };
  }

  if (status === 401 || code === "unauthenticated") {
    return {
      status: "refused",
      reason: "unauthenticated",
      code: code ?? "unauthenticated",
      ...(message ? { message } : {}),
      ...(status !== undefined ? { httpStatus: status } : {}),
    };
  }

  if (status === 403 || code === "forbidden") {
    return {
      status: "refused",
      reason: "forbidden",
      code: code ?? "forbidden",
      ...(message ? { message } : {}),
      ...(status !== undefined ? { httpStatus: status } : {}),
    };
  }

  if (status === 405 || code === "method_not_allowed") {
    return {
      status: "refused",
      reason: "method_not_allowed",
      code: code ?? "method_not_allowed",
      ...(message ? { message } : {}),
      ...(status !== undefined ? { httpStatus: status } : {}),
    };
  }

  if (
    status === 409 ||
    code === "stale_write" ||
    code === "constraint_violation" ||
    code === "invalid_transition" ||
    code === "transition_condition_failed" ||
    code === "state_managed"
  ) {
    return {
      status: "refused",
      reason: "conflict",
      ...(code !== undefined ? { code } : {}),
      ...(message ? { message } : {}),
      ...(status !== undefined ? { httpStatus: status } : {}),
    };
  }

  if (status === 400 || status === 422 || code === "validation" || code === "invalid_id") {
    return {
      status: "refused",
      reason: "validation",
      ...(code !== undefined ? { code } : {}),
      ...(message ? { message } : {}),
      ...(issues !== undefined ? { issues } : {}),
      ...(status !== undefined ? { httpStatus: status } : {}),
    };
  }

  return {
    status: "failed",
    error,
    message,
    ...(code !== undefined ? { code } : {}),
    ...(status !== undefined ? { httpStatus: status } : {}),
  };
}

/** Build a {@link PartState} from a fetcher/query hook's `{ data, isLoading, error }` answer. */
export function partStateFromResult<T>(result: FetchResultLike<T>): PartState<T> {
  if (result.error !== undefined && result.error !== null) {
    return partStateFromError(result.error);
  }
  if (result.isLoading) {
    return result.data !== undefined
      ? { status: "reading", data: result.data }
      : { status: "reading" };
  }
  if (result.data !== undefined) {
    return { status: "ready", data: result.data };
  }
  return { status: "reading" };
}

/** Convert an `EntityFetcher` Promise directly into a settled {@link PartState}. */
export async function toPartState<T>(
  promise: Promise<T>,
): Promise<Exclude<PartState<T>, { status: "reading" }>> {
  try {
    const data = await promise;
    return { status: "ready", data };
  } catch (err) {
    return partStateFromError(err);
  }
}
