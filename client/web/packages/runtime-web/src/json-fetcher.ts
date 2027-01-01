// The browser's door (ADR-0079): screens, forms, records and hooks use the model's field names, and
// the wrapped fetcher sends and reads the fields' JSON names (`@jsonName`). The words of a list
// query are converted by `buildFilterQs`, from the same names table.

import { fromJson, modelNameIn, pathFromJson, toJson, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import type { EntityFetcher } from "./fetcher.js";

const ASKS_FOR_AN_ENVELOPE = /[?&]with(?:Count|More|Next)=/;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The rows of an answer in model names: a row, an array of rows, or the `{ rows, ... }` of a page. */
function replyFromJson(names: JsonNames, path: string, reply: unknown): unknown {
  if (isObject(reply) && Array.isArray(reply["rows"])) {
    // A record may have a list of its own called `rows`; only a page was asked for with a flag.
    if (modelNameIn(names, "rows") === undefined || ASKS_FOR_AN_ENVELOPE.test(path)) {
      return { ...reply, rows: fromJson(names, reply["rows"]) };
    }
  }
  // Text (a CSV file) and an empty answer come back as they are.
  return isObject(reply) && !isPlainObject(reply) ? reply : fromJson(names, reply);
}

/** False for a `Blob`, a `Response` and other objects that are not a JSON value. */
function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

function issuesFromJson(names: JsonNames, holder: unknown): Record<string, unknown> | undefined {
  if (!isObject(holder) || !Array.isArray(holder["issues"])) return undefined;
  const issues = holder["issues"].map((issue: unknown) =>
    isObject(issue) && Array.isArray(issue["path"]) ? { ...issue, path: pathFromJson(names, issue["path"] as PropertyKey[]) } : issue,
  );
  return { issues };
}

/** A copy of what the fetcher threw, whose `issues` (its own, or its body's) name the model's fields. */
function errorFromJson(names: JsonNames, error: unknown): unknown {
  if (!isObject(error)) return error;
  const changed: Record<string, unknown> = { ...issuesFromJson(names, error) };
  for (const member of ["body", "data"]) {
    const issues = issuesFromJson(names, error[member]);
    if (issues !== undefined) changed[member] = { ...(error[member] as object), ...issues };
  }
  if (Object.keys(changed).length === 0) return error;
  const copy = Object.create(Object.getPrototypeOf(error) as object | null, Object.getOwnPropertyDescriptors(error)) as object;
  for (const [member, value] of Object.entries(changed)) {
    Object.defineProperty(copy, member, { value, enumerable: true, configurable: true, writable: true });
  }
  return copy;
}

/**
 * `fetcher` for code that uses model names: a JSON body goes out in the names of `body`, and the
 * answer and the paths of a refusal come back from the names of `reply` and `body`. `body` is the
 * type of the answer when left out, as on the routes of an entity. With no table the names are the
 * same on both sides, and `fetcher` itself is returned.
 */
export function jsonFetcher(fetcher: EntityFetcher, reply: JsonNames | undefined, body: JsonNames | undefined = reply): EntityFetcher {
  if (reply === undefined && body === undefined) return fetcher;
  return async <T>(path: string, init?: RequestInit): Promise<T> => {
    const sent = body !== undefined && typeof init?.body === "string"
      ? { ...init, body: JSON.stringify(toJson(body, JSON.parse(init.body))) }
      : init;
    let answer: unknown;
    try {
      answer = await fetcher<unknown>(path, sent);
    } catch (error) {
      throw body === undefined ? error : errorFromJson(body, error);
    }
    return (reply === undefined ? answer : replyFromJson(reply, path, answer)) as T;
  };
}
