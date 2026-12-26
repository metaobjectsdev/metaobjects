import { useEffect, useRef, useState } from "react";

/** How long a person's typing rests before a list asks the server again. */
export const LIST_SETTLE_MS = 300;

/**
 * The last `value` that stood still for `ms`. A list reads its search and its column filters
 * through this, so typing a word sends one request instead of one per letter.
 */
export function useSettled<T>(value: T, ms: number = LIST_SETTLE_MS): T {
  const [settled, setSettled] = useState(value);
  const key = JSON.stringify(value);
  const settledKey = useRef(key);
  useEffect(() => {
    if (settledKey.current === key) return;
    const timer = setTimeout(() => {
      settledKey.current = key;
      setSettled(value);
    }, ms);
    return () => clearTimeout(timer);
    // `value` is compared by content: a caller may build it anew on every render.
  }, [key, ms]);
  return settled;
}
