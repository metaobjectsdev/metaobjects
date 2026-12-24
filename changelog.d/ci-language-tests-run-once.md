- **Contributor checks: the language tests run once, on GitHub.** The validation gate used to run
  the tests of the changed languages, which the pull request checks then ran again. It now builds,
  type-checks and runs the `gates` lane. The pull request checks also fetch full history for every
  language, so the layout ratchet's "allowlist only shrinks" test compares with the merge base
  there. With a shallow checkout it compared nothing.
