import { describe, test, expect } from "bun:test";
import {
  PART_STATES,
  partStateFromError,
  partStateFromResult,
  toPartState,
  type PartState,
} from "../src/index.js";

function httpError(status: number, body?: Record<string, unknown>, message = `HTTP ${status}`): Error {
  return Object.assign(new Error(message), { status, body });
}

describe("PartState — the five states every part reports", () => {
  test("exports the five canonical state names", () => {
    expect(PART_STATES).toEqual(["reading", "ready", "gone", "refused", "failed"]);
  });

  test("partStateFromResult maps loading, data, and errors", () => {
    expect(partStateFromResult({ isLoading: true })).toEqual({ status: "reading" });
    expect(partStateFromResult({ isLoading: true, data: [1, 2] })).toEqual({ status: "reading", data: [1, 2] });
    expect(partStateFromResult({ isLoading: false, data: { id: 1 } })).toEqual({ status: "ready", data: { id: 1 } });
    expect(partStateFromResult({ error: httpError(404, { error: "not_found" }) })).toMatchObject({
      status: "gone",
      code: "not_found",
    });
  });

  test("partStateFromError maps every REST API contract failure to gone, refused, or failed", () => {
    expect(partStateFromError(httpError(404, { error: "not_found" }))).toMatchObject({
      status: "gone",
      code: "not_found",
    });

    expect(partStateFromError(httpError(401, { error: "unauthenticated" }))).toMatchObject({
      status: "refused",
      reason: "unauthenticated",
      code: "unauthenticated",
      httpStatus: 401,
    });

    expect(partStateFromError(httpError(403, { error: "forbidden" }))).toMatchObject({
      status: "refused",
      reason: "forbidden",
      code: "forbidden",
      httpStatus: 403,
    });

    expect(partStateFromError(httpError(405, { error: "method_not_allowed" }))).toMatchObject({
      status: "refused",
      reason: "method_not_allowed",
      code: "method_not_allowed",
      httpStatus: 405,
    });

    expect(partStateFromError(httpError(409, { error: "stale_write", message: "Row changed" }))).toMatchObject({
      status: "refused",
      reason: "conflict",
      code: "stale_write",
      message: "Row changed",
      httpStatus: 409,
    });

    expect(
      partStateFromError(
        httpError(400, {
          error: "validation",
          issues: [{ path: ["title"], message: "Required", code: "required" }],
        }),
      ),
    ).toMatchObject({
      status: "refused",
      reason: "validation",
      code: "validation",
      issues: [{ path: ["title"], message: "Required", code: "required" }],
      httpStatus: 400,
    });

    const serverErr = httpError(500, { error: "internal" }, "Server crashed");
    expect(partStateFromError(serverErr)).toMatchObject({
      status: "failed",
      code: "internal",
      message: "Server crashed",
      httpStatus: 500,
      error: serverErr,
    });

    const netErr = new TypeError("Failed to fetch");
    expect(partStateFromError(netErr)).toMatchObject({
      status: "failed",
      message: "Failed to fetch",
      error: netErr,
    });
  });

  test("toPartState turns a fetcher promise into a settled PartState", async () => {
    const ok: PartState<{ id: number }> = await toPartState(Promise.resolve({ id: 7 }));
    expect(ok).toEqual({ status: "ready", data: { id: 7 } });

    const gone = await toPartState(Promise.reject(httpError(404, { error: "not_found" })));
    expect(gone.status).toBe("gone");

    const refused = await toPartState(Promise.reject(httpError(403, { error: "forbidden" })));
    expect(refused).toMatchObject({ status: "refused", reason: "forbidden" });
  });
});
