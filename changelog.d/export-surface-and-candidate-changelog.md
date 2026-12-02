- **Every public name a release removes is in its upgrade list, and a candidate carries that
  list.** In 1.3.0 five estates followed the CHANGELOG and hit removed names it did not give, and
  one read a stale copy because the candidate's packages carried none. A new check,
  `scripts/check-export-surface.mjs`, lists each port's public names (TypeScript package entries,
  Python modules, Java and Kotlin classes and their public and protected members, C# types and
  members), compares them with what the last release published (`scripts/export-surface/baseline/`,
  recorded from the registries by `scripts/export-surface/record-published.mjs`), and fails until
  every removed one is named in the "Upgrading from" list or a fragment's `Upgrading:` paragraph.
  It runs in each port's lane of `scripts/ci-local.sh` and before a pre-release candidate
  publishes anything; its first run, against 1.2.3, added 31 missing names to the 1.3.0 upgrade
  list. Every package of a candidate now carries `CHANGELOG.md`: the unreleased sections and a
  link to the released history. It is in each npm package, at each NuGet package's root, in the
  PyPI sdist and the wheel (`metaobjects/CHANGELOG.md`), in each Maven jar
  (`META-INF/CHANGELOG.md`) and in each Cargo crate.
