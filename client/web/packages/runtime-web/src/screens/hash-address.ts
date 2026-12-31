// The address style in which the whole page address lives after the `#`: `#/authors/4?open=9`.
//
// It is an `AddressAdapter` over another one, so `webOpen` and `addressState` read and write
// `/authors/4?open=9` and need to know nothing about the `#`.

import { browserAddress, type AddressAdapter } from "./place.js";

export interface HashAddressOptions {
  /** The address that holds the `#`. Defaults to the browser's. */
  readonly address?: AddressAdapter | undefined;
}

/** What follows the first `#`, as an address of its own; `"/"` when nothing does. */
function afterHash(address: string): string {
  const at = address.indexOf("#");
  const inner = at === -1 ? "" : address.slice(at + 1);
  return inner.startsWith("/") ? inner : `/${inner}`;
}

/**
 * Keep the whole page address after the `#`. What stands before the `#` is never changed, so one
 * file served at one path is enough for every page of the application.
 *
 * A pushed address also fires `hashchange`, which `history.pushState` on its own does not, so a
 * router that listens for it follows. A replaced one does not: it is the same page.
 */
export function hashAddress(options: HashAddressOptions = {}): AddressAdapter {
  const outer = options.address ?? browserAddress();
  const inBrowser = options.address === undefined && typeof window !== "undefined";
  const around = (inner: string): string => {
    const address = outer.current();
    const at = address.indexOf("#");
    return `${at === -1 ? address : address.slice(0, at)}#${inner.startsWith("/") ? inner : `/${inner}`}`;
  };
  return {
    current: () => afterHash(outer.current()),
    push(address) {
      outer.push(around(address));
      if (inBrowser) window.dispatchEvent(new Event("hashchange"));
    },
    replace(address) {
      outer.replace(around(address));
    },
    subscribe(listener) {
      // One move may be told twice (`popstate`, then `hashchange`); the listener hears it once.
      let last = afterHash(outer.current());
      const tell = (): void => {
        const now = afterHash(outer.current());
        if (now === last) return;
        last = now;
        listener(now);
      };
      const stop = outer.subscribe?.(tell);
      if (inBrowser) window.addEventListener("hashchange", tell);
      return () => {
        stop?.();
        if (inBrowser) window.removeEventListener("hashchange", tell);
      };
    },
    href: (address) => `#${address.startsWith("/") ? address : `/${address}`}`,
    parse: (link) => (link.includes("#") ? afterHash(link) : link),
  };
}
