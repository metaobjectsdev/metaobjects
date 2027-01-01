# openai

Taken from the vendor's own published description, at a pinned revision, so the numbers below
can be checked rather than taken on trust.

| | |
|---|---|
| Source | [openai/openai-openapi](https://github.com/openai/openai-openapi/blob/8485dc76e807cb2a35b6aa1dee6843ae8f73286e) |
| File | [`openapi.json`](https://github.com/openai/openai-openapi/blob/8485dc76e807cb2a35b6aa1dee6843ae8f73286e/openapi.json) |
| Revision | `8485dc76e807cb2a35b6aa1dee6843ae8f73286e` |
| Licence | MIT |

## What was cut

The published document describes **437 calls** over **1219 shapes**.
This corpus keeps **5 calls** and the **51 shapes** those calls
reach, and nothing else. None of the five kept calls carries a key in its path, so the vendor file holds all of them and there is nothing in the second file.

Of the 5 kept calls, 5 carry no key in their path and live in
`meta.vendor.json`; 0 carry one and live in `calls-with-path-key.json`, unchanged.

Descriptions and example values were stripped on the way in. No credentials, no captured
traffic, no private document of anyone's.

## Files

| File | What it holds |
|---|---|
| `meta.vendor.json` | the shapes and the calls with no key in the path; must load, generate and compile |
| `calls-with-path-key.json` | the real calls that carry a key in the path, verbatim |
| [`LICENSE`](LICENSE) | the vendor's licence, copied from the pinned revision |

See the [corpus README](../README.md) for why the two are apart and for `known-faults.json`.
