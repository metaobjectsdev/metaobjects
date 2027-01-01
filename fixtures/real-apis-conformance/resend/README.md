# resend

Taken from the vendor's own published description, at a pinned revision, so the numbers below
can be checked rather than taken on trust.

| | |
|---|---|
| Source | [resend/resend-openapi](https://github.com/resend/resend-openapi/blob/1972f56169cdf95ff96c295c37e6d07bcc477f46) |
| File | [`resend.json`](https://github.com/resend/resend-openapi/blob/1972f56169cdf95ff96c295c37e6d07bcc477f46/resend.json) |
| Revision | `1972f56169cdf95ff96c295c37e6d07bcc477f46` |
| Licence | MIT |

## What was cut

The published document describes **150 calls** over **384 shapes**.
This corpus keeps **5 calls** and the **17 shapes** those calls
reach, and nothing else. `emails.send` and `emails.list` carry no key in the path; `emails.get`, `emails.update` and `domains.get` address a row by `{email_id}` or `{domain_id}`.

Of the 5 kept calls, 2 carry no key in their path and live in
`meta.vendor.json`; 3 carry one and live in `calls-with-path-key.json`, unchanged.

Descriptions and example values were stripped on the way in. No credentials, no captured
traffic, no private document of anyone's.

## Files

| File | What it holds |
|---|---|
| `meta.vendor.json` | the shapes and the calls with no key in the path; must load, generate and compile |
| `calls-with-path-key.json` | the real calls that carry a key in the path, verbatim |
| [`LICENSE`](LICENSE) | the vendor's licence, copied from the pinned revision |

See the [corpus README](../README.md) for why the two are apart and for `known-faults.json`.
