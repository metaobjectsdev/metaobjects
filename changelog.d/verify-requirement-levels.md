- **verify, gen: a project can refuse requirements with no place, and defaults nobody answered.**
  Three settings under `verify.requirements` in `.metaobjects/config.json`, in every port, each
  off when absent. `"levels": "required"` refuses a requirement of the project's own that has no
  level (`ERR_REQUIREMENT_NO_LEVEL`), a tree that does not start at level 1
  (`ERR_REQUIREMENT_NO_LEVEL_ONE`) and a functional level 5 that is not directly under a level 4
  (`ERR_REQUIREMENT_L5_WITHOUT_L4`). `"levelOne": <n>` refuses more functional level 1
  requirements than the project declares (`ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE`).
  `"answered": ["<package>"]` refuses an architectural requirement in a listed package, with no
  level or at level 3 or deeper, that has no answer: live with what makes it true, deferred, accepted
  with a reason, or retired (`ERR_REQUIREMENT_UNANSWERED`); only levels 1 and 2 are excused. In a
  listed package the answer decides, so `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS` is not reported there.
  With any of the three on, `meta gen`, `metaobjects gen`,
  `mvn metaobjects:generate`, `dotnet meta gen` and `cargo meta gen` write no file while the
  requirement gate reports an error. `meta init` writes `"levels": "required"` in a new project. ADR-0057 Amendment 3; see `docs/features/requirements.md`.

  **Levels 4 and 5 may name any part of the model.** Level 4 says what the software does, level 5
  how it does it; neither is tied to an object or a member any more, so a level 4 may name a field
  and a level 5 an object. `metamodelVersion` does not move.

  Upgrading: nothing to change in a project. `verify` no longer reports
  `ERR_REQUIREMENT_L4_NOT_OBJECT` or `ERR_REQUIREMENT_L5_NOT_MEMBER`, and the constants of those
  names are gone from `RequirementCheck` in C# (`MetaObjects.Core.Requirement`) and on the JVM
  (`com.metaobjects.requirement`), from `metaobjects.requirement_check` in Python and from
  `metaobjects::requirement_check` in Rust; nothing replaces them, so delete a suppression or a
  reference that names one. A Rust program that writes out a `RulesSettings` or a `RequirementScanOptions`
  adds the new fields (or ends it with `..Default::default()`), and `RulesSettings` is `Clone` but no
  longer `Copy`.
