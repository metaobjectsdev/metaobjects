import { useEffect, useRef, useState } from "react";

/** How long a person's typing rests before a list asks the server again. */
export const LIST_SETTLE_MS = 300;

/**
 * The last `value` that stood still for `ms`. A list reads its search and its column filters
 * through this, so typing a word sends one request instead of one per letter. When `epoch`
 * changes the value was not typed (it came from the address), and it counts at once.
 */
export function useSettled<T>(value: T, ms: number = LIST_SETTLE_MS, epoch = 0): T {
  const [settled, setSettled] = useState(value);
  const [seenEpoch, setSeenEpoch] = useState(epoch);
  const key = JSON.stringify(value);
  const settledKey = useRef(key);
  const atOnce = seenEpoch !== epoch;
  if (atOnce) {
    setSeenEpoch(epoch);
    setSettled(value);
    settledKey.current = key;
  }
  useEffect(() => {
    if (settledKey.current === key) return;
    const timer = setTimeout(() => {
      settledKey.current = key;
      setSettled(value);
    }, ms);
    return () => clearTimeout(timer);
    // `value` is compared by content: a caller may build it anew on every render.
  }, [key, ms]);
  return atOnce ? value : settled;
}
