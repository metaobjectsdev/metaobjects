# github

Taken from the vendor's own published description, at a pinned revision, so the numbers below
can be checked rather than taken on trust.

| | |
|---|---|
| Source | [github/rest-api-description](https://github.com/github/rest-api-description/blob/f6e4f83cce295bae027f1e53bb6d36c97c945f5e/descriptions/api.github.com) |
| File | [`descriptions/api.github.com/api.github.com.json`](https://github.com/github/rest-api-description/blob/f6e4f83cce295bae027f1e53bb6d36c97c945f5e/descriptions/api.github.com/api.github.com.json) |
| Revision | `f6e4f83cce295bae027f1e53bb6d36c97c945f5e` |
| Licence | MIT |

## What was cut

The published document describes **1307 calls** over **2738 shapes**.
This corpus keeps **5 calls** and the **69 shapes** those calls
reach, and nothing else. Four of the five kept calls address a row by keys in the path — `{owner}`, `{repo}`, `{pull_number}`, `{ref}`, `{gist_id}`, `{event_id}` — and one, listing the authenticated user's email addresses, carries none.

Of the 5 kept calls, 1 carry no key in their path and live in
`meta.vendor.json`; 4 carry one and live in `calls-with-path-key.json`, unchanged.

Descriptions and example values were stripped on the way in. No credentials, no captured
traffic, no private document of anyone's.

## Files

| File | What it holds |
|---|---|
| `meta.vendor.json` | the shapes and the calls with no key in the path; must load, generate and compile |
| `calls-with-path-key.json` | the real calls that carry a key in the path, verbatim |
| [`LICENSE.md`](LICENSE.md) | the vendor's licence, copied from the pinned revision |

See the [corpus README](../README.md) for why the two are apart and for `known-faults.json`.
