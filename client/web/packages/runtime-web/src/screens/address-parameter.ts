// One parameter of the page's address, read and written without touching the rest: which record is
// open beside a list (`?open=4`), which tab is shown (`?tab=chapters`).

import type { AddressAdapter } from "./place.js";

function split(address: string): { path: string; segments: string[]; hash: string } {
  const h = address.indexOf("#");
  const base = h === -1 ? address : address.slice(0, h);
  const q = base.indexOf("?");
  return {
    path: q === -1 ? base : base.slice(0, q),
    segments: q === -1 ? [] : base.slice(q + 1).split("&").filter(Boolean),
    hash: h === -1 ? "" : address.slice(h),
  };
}

function nameOf(segment: string): string {
  const own = segment.split("=")[0]!.replace(/\+/g, " ");
  try {
    return decodeURIComponent(own);
  } catch {
    return own;
  }
}

function isNamed(segment: string, name: string): boolean {
  return nameOf(segment) === name;
}

/** The value of `name` in `address`, or `undefined` when it is not there. */
export function addressParameter(address: string, name: string): string | undefined {
  const segment = split(address).segments.find((s) => isNamed(s, name));
  if (segment === undefined) return undefined;
  const eq = segment.indexOf("=");
  const raw = eq === -1 ? "" : segment.slice(eq + 1).replace(/\+/g, " ");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** `address` with `name` set to `value`, or without it when `value` is left out. */
export function withAddressParameter(address: string, name: string, value: string | undefined): string {
  const { path, segments, hash } = split(address);
  const others = segments.filter((s) => !isNamed(s, name));
  if (value !== undefined) others.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  return `${path}${others.length > 0 ? `?${others.join("&")}` : ""}${hash}`;
}

/** Set one parameter of the current address; does nothing when it is so already. */
export function setAddressParameter(
  address: AddressAdapter,
  name: string,
  value: string | undefined,
  mode: "push" | "replace" = "replace",
): void {
  if (addressParameter(address.current(), name) === value) return;
  address[mode](withAddressParameter(address.current(), name, value));
}

/** `address` without the list conditions on `field` (`filter[field]...`), or without any of them. */
export function withoutAddressFilter(address: string, field?: string): string {
  const { path, segments, hash } = split(address);
  const start = field === undefined ? "filter[" : `filter[${field}]`;
  const others = segments.filter((s) => !nameOf(s).startsWith(start));
  return `${path}${others.length > 0 ? `?${others.join("&")}` : ""}${hash}`;
}
