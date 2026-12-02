// Cloudflare Turnstile bot check for React: <TurnstileWidget>, the useTurnstile() hook that keeps
// its token, and the idempotent script loader both use. No dependency beyond React: the widget is
// Cloudflare's own script, loaded once per page on first use.
//
// SSR-safe: nothing touches `document` or `window` until an effect runs, so a server render
// emits only the empty container.
//
// Verify the token server-side, once, on the request it came with: `verifyTurnstileToken` or
// the Hono `turnstile()` middleware in @metaobjectsdev/runtime-ts do that.

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ForwardedRef,
} from "react";

/** Cloudflare's script, in explicit-render mode: nothing renders until a widget asks. */
export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The error code `onError` receives when Cloudflare's script itself could not load. */
export const TURNSTILE_SCRIPT_LOAD_ERROR = "script-load-failed";

/** The render options this package passes to Cloudflare (a subset of what Turnstile accepts). */
export interface TurnstileRenderOptions {
  sitekey: string;
  callback?: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: (code?: string) => boolean | void;
  theme?: TurnstileTheme;
  size?: TurnstileSize;
  action?: string;
  cData?: string;
  appearance?: TurnstileAppearance;
  language?: string;
}

/** The narrow surface of `window.turnstile` this package uses. */
export interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | undefined;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
  getResponse(widgetId?: string): string | undefined;
}

export type TurnstileTheme = "auto" | "light" | "dark";
export type TurnstileSize = "normal" | "flexible" | "compact";
export type TurnstileAppearance = "always" | "execute" | "interaction-only";

function turnstileApi(): TurnstileApi | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { turnstile?: TurnstileApi }).turnstile;
}

let loading: Promise<TurnstileApi | undefined> | null = null;

/**
 * Load Cloudflare's Turnstile script once per page and resolve with its API. Safe to call from
 * many components: they share one `<script>` tag. Resolves `undefined` during a server render.
 * A failed load rejects, and the next call tries again.
 */
export function loadTurnstileScript(): Promise<TurnstileApi | undefined> {
  if (typeof document === "undefined") return Promise.resolve(undefined);
  const ready = turnstileApi();
  if (ready) return Promise.resolve(ready);
  if (loading) return loading;
  loading = new Promise<TurnstileApi | undefined>((resolve, reject) => {
    const scriptBase = TURNSTILE_SCRIPT_URL.split("?")[0]!;
    let script = document.querySelector<HTMLScriptElement>(`script[src^="${scriptBase}"]`);
    if (!script) {
      script = document.createElement("script");
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener("load", () => {
      // Once loaded, `window.turnstile` is the cache; the promise is only for callers mid-load.
      loading = null;
      const api = turnstileApi();
      if (api) resolve(api);
      else reject(new Error("Turnstile script loaded but window.turnstile is missing"));
    });
    script.addEventListener("error", () => {
      loading = null;
      script?.remove();
      reject(new Error("Turnstile script failed to load"));
    });
  });
  return loading;
}

/** Imperative handle to a rendered widget. */
export interface TurnstileHandle {
  /** Ask for a fresh challenge: do this after each submit, since a token is single-use. */
  reset(): void;
  /** The current token, if the widget holds one. */
  getResponse(): string | undefined;
}

export interface TurnstileWidgetProps {
  /** The Turnstile site key (public). */
  siteKey: string;
  /** A challenge was solved: send this token with the request it protects. */
  onToken: (token: string) => void;
  /** The token expired before it was used; the widget fetches a new one. Drop the old token. */
  onExpire?: () => void;
  /** The challenge or the script failed. `code` is Cloudflare's error code, or `script-load-failed`. */
  onError?: (code?: string) => void;
  theme?: TurnstileTheme;
  size?: TurnstileSize;
  /** A label for this widget's purpose, returned by siteverify so the server can check it. */
  action?: string;
  /** Customer data returned by siteverify. */
  cData?: string;
  appearance?: TurnstileAppearance;
  language?: string;
  /** Class name on the container element. */
  className?: string;
}

function TurnstileWidgetInner(props: TurnstileWidgetProps, ref: ForwardedRef<TurnstileHandle>) {
  const { siteKey, theme, size, action, cData, appearance, language, className } = props;
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);
  // The latest handlers, so a parent re-render with new closures does not re-render the widget.
  const handlers = useRef(props);
  handlers.current = props;

  useImperativeHandle(ref, () => ({
    reset() {
      const api = turnstileApi();
      if (api && widgetId.current !== undefined) api.reset(widgetId.current);
    },
    getResponse() {
      const api = turnstileApi();
      return api && widgetId.current !== undefined ? api.getResponse(widgetId.current) : undefined;
    },
  }), []);

  useEffect(() => {
    let active = true;
    loadTurnstileScript()
      .then((api) => {
        if (!active || !api || !container.current) return;
        const options: TurnstileRenderOptions = {
          sitekey: siteKey,
          callback: (token) => handlers.current.onToken(token),
          "expired-callback": () => handlers.current.onExpire?.(),
          "error-callback": (code) => {
            handlers.current.onError?.(code);
            // Handled: stop Cloudflare also logging it to the console.
            return handlers.current.onError !== undefined;
          },
        };
        if (theme !== undefined) options.theme = theme;
        if (size !== undefined) options.size = size;
        if (action !== undefined) options.action = action;
        if (cData !== undefined) options.cData = cData;
        if (appearance !== undefined) options.appearance = appearance;
        if (language !== undefined) options.language = language;
        widgetId.current = api.render(container.current, options);
      })
      .catch(() => {
        if (active) handlers.current.onError?.(TURNSTILE_SCRIPT_LOAD_ERROR);
      });
    return () => {
      active = false;
      const api = turnstileApi();
      if (api && widgetId.current !== undefined) api.remove(widgetId.current);
      widgetId.current = undefined;
    };
  }, [siteKey, theme, size, action, cData, appearance, language]);

  return <div ref={container} className={className} data-turnstile="" />;
}

/**
 * Cloudflare Turnstile's widget. Renders a container and, in the browser, Cloudflare's challenge
 * into it; reports each token through `onToken`. Pass a `ref` for `reset()` / `getResponse()`, or
 * use `useTurnstile()` to hold the token and the ref for you.
 */
export const TurnstileWidget = forwardRef<TurnstileHandle, TurnstileWidgetProps>(TurnstileWidgetInner);
TurnstileWidget.displayName = "TurnstileWidget";

export interface UseTurnstileReturn {
  /** The current token: `null` before a challenge is solved, after it expires or errors, and after `reset()`. */
  token: string | null;
  /** The last error code, if the latest challenge failed. */
  error: string | null;
  /** Clear the token and ask the widget for a fresh challenge (a token is single-use). */
  reset: () => void;
  /** Spread onto `<TurnstileWidget siteKey={...} {...widgetProps} />`. */
  widgetProps: {
    ref: (handle: TurnstileHandle | null) => void;
    onToken: (token: string) => void;
    onExpire: () => void;
    onError: (code?: string) => void;
  };
}

/**
 * Hold a Turnstile widget's token: `token` is set when a challenge is solved and cleared on
 * expiry, error and `reset()`.
 *
 *     const turnstile = useTurnstile();
 *     <TurnstileWidget siteKey={siteKey} action="ask" {...turnstile.widgetProps} />
 *     <button disabled={!turnstile.token} onClick={() => { send(turnstile.token!); turnstile.reset(); }} />
 */
export function useTurnstile(): UseTurnstileReturn {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const handle = useRef<TurnstileHandle | null>(null);

  const reset = useCallback(() => {
    setToken(null);
    setError(null);
    handle.current?.reset();
  }, []);

  const widgetProps = useMemo<UseTurnstileReturn["widgetProps"]>(() => ({
    ref: (h) => { handle.current = h; },
    onToken: (t) => { setToken(t); setError(null); },
    onExpire: () => setToken(null),
    onError: (code) => { setToken(null); setError(code ?? "error"); },
  }), []);

  return { token, error, reset, widgetProps };
}
