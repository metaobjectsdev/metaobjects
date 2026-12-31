// The window's width, for the parts that are drawn differently on a phone.

export interface MediaWatch {
  matches(): boolean;
  subscribe(listener: () => void): () => void;
}

/** Whether the window is narrower than `below` pixels; never so where there is no window. */
export function narrowerThan(below: number): MediaWatch {
  const query = typeof globalThis.matchMedia === "function"
    ? globalThis.matchMedia(`(max-width: ${below - 0.02}px)`)
    : undefined;
  return {
    matches: () => query?.matches ?? false,
    subscribe(listener) {
      query?.addEventListener("change", listener);
      return () => query?.removeEventListener("change", listener);
    },
  };
}
