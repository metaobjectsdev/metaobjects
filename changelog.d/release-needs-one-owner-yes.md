- **release tooling: a release needs one yes from the owner, and no other step by a person.**
  `scripts/publish-release.mjs <version> --owner-yes <version>` publishes to every registry, tags,
  writes the GitHub release and deploys the website. It publishes the validated Maven Central
  deployment itself, so nobody opens the Central page. Every publish workflow refuses to run without
  a yes that names the exact version, and no tag starts one any more. The published packages do not
  change.
