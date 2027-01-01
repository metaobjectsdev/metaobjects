# stripe

Taken from the vendor's own published description, at a pinned revision, so the numbers below
can be checked rather than taken on trust.

| | |
|---|---|
| Source | [stripe/openapi](https://github.com/stripe/openapi/blob/659d57df0bc18a5d473acdb5b2c42c667ba2485e/latest) |
| File | [`latest/openapi.spec3.json`](https://github.com/stripe/openapi/blob/659d57df0bc18a5d473acdb5b2c42c667ba2485e/latest/openapi.spec3.json) |
| Revision | `659d57df0bc18a5d473acdb5b2c42c667ba2485e` |
| Licence | MIT |

## What was cut

The published document describes **737 calls** over **5467 shapes**.
This corpus keeps **3 calls** and the **174 shapes** those calls
reach, and nothing else. Stripe was kept whole enough to hold a circle — `ApiErrors` reaches `PaymentIntent`, which reaches `ApiErrors` back — and calls whose fields are named `in` and `is`, which are reserved words in several of these languages.

Of the 3 kept calls, 2 carry no key in their path and live in
`meta.vendor.json`; 1 carry one and live in `calls-with-path-key.json`, unchanged.

Descriptions and example values were stripped on the way in. No credentials, no captured
traffic, no private document of anyone's.

## Files

| File | What it holds |
|---|---|
| `meta.vendor.json` | the shapes and the calls with no key in the path; must load, generate and compile |
| `calls-with-path-key.json` | the real calls that carry a key in the path, verbatim |
| [`LICENSE`](LICENSE) | the vendor's licence, copied from the pinned revision |

See the [corpus README](../README.md) for why the two are apart and for `known-faults.json`.
