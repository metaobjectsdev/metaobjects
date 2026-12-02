import "./setup.js";
import { describe, test, expect, afterEach } from "bun:test";
import { render, cleanup, act, fireEvent, screen, waitFor } from "@testing-library/react";
// @ts-expect-error -- the workspace installs react-dom without @types/react-dom
import { renderToString as renderToStringUntyped } from "react-dom/server";
import React, { createRef } from "react";
import {
  TurnstileWidget,
  useTurnstile,
  loadTurnstileScript,
  TURNSTILE_SCRIPT_URL,
  type TurnstileApi,
  type TurnstileHandle,
  type TurnstileRenderOptions,
} from "../src/turnstile.js";

const renderToString = renderToStringUntyped as (element: React.ReactElement) => string;

/** A stand-in for Cloudflare's `window.turnstile`, recording every call. */
interface FakeTurnstile extends TurnstileApi {
  rendered: { el: HTMLElement; opts: TurnstileRenderOptions; id: string }[];
  resets: (string | undefined)[];
  removed: (string | undefined)[];
}

function installFake(): FakeTurnstile {
  const fake: FakeTurnstile = {
    rendered: [],
    resets: [],
    removed: [],
    render(el, opts) {
      const id = `w${fake.rendered.length + 1}`;
      fake.rendered.push({ el, opts, id });
      return id;
    },
    reset(id) { fake.resets.push(id); },
    remove(id) { fake.removed.push(id); },
    getResponse: () => "current-token",
  };
  (window as unknown as { turnstile?: TurnstileApi }).turnstile = fake;
  return fake;
}

function uninstall(): void {
  delete (window as unknown as { turnstile?: TurnstileApi }).turnstile;
  for (const s of Array.from(document.querySelectorAll("script"))) s.remove();
}

afterEach(() => {
  cleanup();
  uninstall();
});

describe("loadTurnstileScript", () => {
  test("adds Cloudflare's script once, and a failed load can be retried", async () => {
    uninstall();
    const first = loadTurnstileScript();
    const again = loadTurnstileScript();
    expect(again).toBe(first);
    const scripts = document.querySelectorAll(`script[src="${TURNSTILE_SCRIPT_URL}"]`);
    expect(scripts).toHaveLength(1);

    scripts[0]!.dispatchEvent(new window.Event("error"));
    await expect(first).rejects.toThrow("failed to load");
    expect(document.querySelectorAll("script")).toHaveLength(0);

    const retry = loadTurnstileScript();
    const script = document.querySelector(`script[src="${TURNSTILE_SCRIPT_URL}"]`)!;
    const fake = installFake();
    script.dispatchEvent(new window.Event("load"));
    expect(await retry).toBe(fake);
  });

  test("resolves at once when the API is already on the page", async () => {
    const fake = installFake();
    expect(await loadTurnstileScript()).toBe(fake);
    expect(document.querySelectorAll("script")).toHaveLength(0);
  });
});

describe("TurnstileWidget", () => {
  test("server render emits only the empty container", () => {
    const html = renderToString(<TurnstileWidget siteKey="k" onToken={() => {}} className="bot-check" />);
    expect(html).toContain('class="bot-check"');
    expect(html).not.toContain("<script");
  });

  test("renders the challenge with the site key and options, and reports tokens, expiry and errors", async () => {
    const fake = installFake();
    const events: string[] = [];
    render(
      <TurnstileWidget
        siteKey="site-1"
        theme="dark"
        action="ask"
        onToken={(t) => events.push(`token:${t}`)}
        onExpire={() => events.push("expired")}
        onError={(c) => events.push(`error:${c}`)}
      />,
    );
    await waitFor(() => expect(fake.rendered).toHaveLength(1));
    const { opts, el } = fake.rendered[0]!;
    expect(el.hasAttribute("data-turnstile")).toBe(true);
    expect(opts.sitekey).toBe("site-1");
    expect(opts.theme).toBe("dark");
    expect(opts.action).toBe("ask");
    expect("size" in opts).toBe(false);

    opts.callback!("t1");
    opts["expired-callback"]!();
    expect(opts["error-callback"]!("110200")).toBe(true);
    expect(events).toEqual(["token:t1", "expired", "error:110200"]);
  });

  test("reset() and getResponse() reach the rendered widget, and unmount removes it", async () => {
    const fake = installFake();
    const ref = createRef<TurnstileHandle>();
    const { unmount } = render(<TurnstileWidget ref={ref} siteKey="k" onToken={() => {}} />);
    await waitFor(() => expect(fake.rendered).toHaveLength(1));
    ref.current!.reset();
    expect(fake.resets).toEqual(["w1"]);
    expect(ref.current!.getResponse()).toBe("current-token");
    unmount();
    expect(fake.removed).toEqual(["w1"]);
  });

  test("a new site key re-renders the challenge; new handler closures do not", async () => {
    const fake = installFake();
    const { rerender } = render(<TurnstileWidget siteKey="a" onToken={() => {}} />);
    await waitFor(() => expect(fake.rendered).toHaveLength(1));
    const seen: string[] = [];
    rerender(<TurnstileWidget siteKey="a" onToken={(t) => seen.push(t)} />);
    fake.rendered[0]!.opts.callback!("latest");
    expect(seen).toEqual(["latest"]);
    rerender(<TurnstileWidget siteKey="b" onToken={() => {}} />);
    await waitFor(() => expect(fake.rendered).toHaveLength(2));
    expect(fake.removed).toEqual(["w1"]);
    expect(fake.rendered[1]!.opts.sitekey).toBe("b");
  });

  test("a script that will not load is reported through onError", async () => {
    uninstall();
    const codes: (string | undefined)[] = [];
    render(<TurnstileWidget siteKey="k" onToken={() => {}} onError={(c) => codes.push(c)} />);
    const script = document.querySelector(`script[src="${TURNSTILE_SCRIPT_URL}"]`)!;
    await act(async () => { script.dispatchEvent(new window.Event("error")); });
    await waitFor(() => expect(codes).toEqual(["script-load-failed"]));
  });
});

describe("useTurnstile", () => {
  function Form({ onSend }: { onSend: (token: string) => void }) {
    const ts = useTurnstile();
    return (
      <div>
        <TurnstileWidget siteKey="k" {...ts.widgetProps} />
        <span data-testid="state">{ts.token ?? `none:${ts.error ?? ""}`}</span>
        <button type="button" disabled={!ts.token} onClick={() => { onSend(ts.token!); ts.reset(); }}>send</button>
      </div>
    );
  }

  test("holds the token until it is used, expires or errors", async () => {
    const fake = installFake();
    const sent: string[] = [];
    render(<Form onSend={(t) => sent.push(t)} />);
    await waitFor(() => expect(fake.rendered).toHaveLength(1));
    const opts = fake.rendered[0]!.opts;
    const state = () => screen.getByTestId("state").textContent;
    expect(state()).toBe("none:");

    act(() => opts.callback!("t1"));
    expect(state()).toBe("t1");
    act(() => opts["expired-callback"]!());
    expect(state()).toBe("none:");

    act(() => opts.callback!("t2"));
    act(() => { opts["error-callback"]!("300010"); });
    expect(state()).toBe("none:300010");

    act(() => opts.callback!("t3"));
    fireEvent.click(screen.getByText("send"));
    expect(sent).toEqual(["t3"]);
    expect(state()).toBe("none:");
    expect(fake.resets).toEqual(["w1"]);
  });
});
