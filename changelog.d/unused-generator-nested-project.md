- **TypeScript: `meta verify` no longer calls a nested project's generator unused when only the
  outer project imports its output.** Before it advises `generatorsOff`, it now reads the rest of
  the repository as well, not only the project's own tree. If you followed that advice in a nested
  project, remove the name from `generatorsOff` and run `meta gen` to get the files back.
