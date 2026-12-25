- **cli: three advisory findings.** `enum-literal` (a declared enum member typed as a string),
  `ship-without-verify` and `gen-before-verify` (`package.json` scripts that ship unverified, or
  regenerate before they verify). None fails a build, and each is declined with one
  `verify.antiPatternIgnore` line.
