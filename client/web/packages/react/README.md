# @metaobjectsdev/react

React runtime for metaobjects: `useEntityForm` hook (react-hook-form integration) and `<CurrencyInput>` component. Pairs with `@metaobjectsdev/codegen-ts-react`, which generates `<Entity>.form.tsx` files that import from this package.

## Install

```bash
pnpm add @metaobjectsdev/react
```

## Bot check: `<TurnstileWidget>` and `useTurnstile()`

A Cloudflare Turnstile challenge for any form: no dependency beyond React, Cloudflare's script
loaded once per page on first use, and SSR-safe (a server render emits only the empty container).
Verify the token on the server with `verifyTurnstileToken` from
`@metaobjectsdev/runtime-ts/turnstile`, or the Hono `turnstile()` middleware from
`@metaobjectsdev/runtime-ts/turnstile/hono`.

```tsx
import { useState } from "react";
import { TurnstileWidget, useTurnstile } from "@metaobjectsdev/react";

function AskForm({ siteKey, onAsk }: { siteKey: string; onAsk: (q: string, token: string) => void }) {
  const [question, setQuestion] = useState("");
  const turnstile = useTurnstile();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      if (!turnstile.token) return;
      onAsk(question, turnstile.token);
      turnstile.reset(); // a token is single-use: ask for a fresh challenge
    }}>
      <textarea value={question} onChange={(e) => setQuestion(e.target.value)} />
      <TurnstileWidget siteKey={siteKey} action="ask" theme="auto" {...turnstile.widgetProps} />
      <button disabled={!turnstile.token}>Ask</button>
    </form>
  );
}
```

`useTurnstile()` returns `{ token, error, reset, widgetProps }`: `token` is set when a challenge is
solved and cleared on expiry, error and `reset()`. To manage the token yourself, pass the callbacks
directly: `<TurnstileWidget siteKey onToken onExpire? onError? theme? size? action? cData?
appearance? language? className? ref? />`, where the `ref` handle offers `reset()` and
`getResponse()`. `onError` receives Cloudflare's error code, or `script-load-failed` when the
script itself could not load. Changing `siteKey`, `theme`, `size`, `action`, `cData`,
`appearance` or `language` renders a new challenge; new callback closures do not.
`loadTurnstileScript()` is exported for a custom integration.

Cloudflare's always-pass test site key (`1x00000000000000000000AA`) lets every visitor through;
`detectTurnstileTestKey` in `@metaobjectsdev/runtime-ts/turnstile` recognises it, so a server can
refuse to start in production with one configured.

## License

Apache-2.0.
