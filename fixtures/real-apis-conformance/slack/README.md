# slack

Taken from the vendor's own published description, at a pinned revision, so the numbers below
can be checked rather than taken on trust.

| | |
|---|---|
| Source | [slackapi/slack-api-specs](https://github.com/slackapi/slack-api-specs/blob/bc08db49625630e3585bf2f1322128ea04f2a7f3/web-api) |
| File | [`web-api/slack_web_openapi_v2.json`](https://github.com/slackapi/slack-api-specs/blob/bc08db49625630e3585bf2f1322128ea04f2a7f3/web-api/slack_web_openapi_v2.json) |
| Revision | `bc08db49625630e3585bf2f1322128ea04f2a7f3` |
| Licence | MIT |

## What was cut

The published document describes **174 calls** over **398 shapes**.
This corpus keeps **4 calls** and the **21 shapes** those calls
reach, and nothing else. Slack's Web API puts every identifier in the request body, so none of the four kept calls carries a key in its path.

Of the 4 kept calls, 4 carry no key in their path and live in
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
