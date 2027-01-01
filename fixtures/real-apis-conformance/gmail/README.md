# gmail

Taken from the vendor's own published description, at a pinned revision, so the numbers below
can be checked rather than taken on trust.

| | |
|---|---|
| Source | [googleapis/discovery-artifact-manager](https://github.com/googleapis/discovery-artifact-manager/blob/cc7e56b88b3c338aeddf5d7098d3d589bf017a0c/discoveries) |
| File | [`discoveries/gmail.v1.json`](https://github.com/googleapis/discovery-artifact-manager/blob/cc7e56b88b3c338aeddf5d7098d3d589bf017a0c/discoveries/gmail.v1.json) |
| Revision | `cc7e56b88b3c338aeddf5d7098d3d589bf017a0c` |
| Licence | Apache-2.0 |

## What was cut

The published document describes **79 calls** over **132 shapes**.
This corpus keeps **5 calls** and the **20 shapes** those calls
reach, and nothing else. Every Gmail operation sits under `/users/{userId}`, so all five kept calls carry a key in their path and the vendor file holds shapes only.

Of the 5 kept calls, 0 carry no key in their path and live in
`meta.vendor.json`; 5 carry one and live in `calls-with-path-key.json`, unchanged.

Descriptions and example values were stripped on the way in. No credentials, no captured
traffic, no private document of anyone's.

## Files

| File | What it holds |
|---|---|
| `meta.vendor.json` | the shapes and the calls with no key in the path; must load, generate and compile |
| `calls-with-path-key.json` | the real calls that carry a key in the path, verbatim |
| [`LICENSE`](LICENSE) | the vendor's licence, copied from the pinned revision |

See the [corpus README](../README.md) for why the two are apart and for `known-faults.json`.
