- **Contributor checks: validation runs the tests of every language a branch changed.** The gate's
  test command builds the TypeScript workspace and then runs `scripts/ci-local.sh --affected`, which
  runs the changed languages side by side.
