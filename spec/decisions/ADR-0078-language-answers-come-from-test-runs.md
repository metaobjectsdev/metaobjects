# ADR-0078: A language's answer comes from its own test run

## Status

**Accepted** (2026-12-31). Built in two steps: first the list, the proof lines and the checks on pull
requests and releases, then an answer for every row, the messages to users and the generated tables.

## Context

MetaObjects ships the same capabilities in six languages. Coverage is described in several
hand-written places: the capability list, the generator and vocabulary manifests, the
language-differences page, the README matrix, the conformance matrix, and per-port gap notes. A
claim that a port has a capability is checked only for the existence of a file. A test that is
skipped, returns early, or is never written leaves the claim unchanged. Capabilities were missing in
some ports, and the tools gave no clear error or warning; some were also not on the public page.

The requirement ledger records each promise with one status for all ports. `meta verify
--requirement-results` reads test outcomes, but merges all files into one verdict, so a pass in one
port hides a skip in another.

## Decision

1. **One list.** `agent-context/shared/capabilities.yaml` is the only hand-written statement of what
   each port covers. Every row links to the ledger, as before.
2. **Only gaps are written.** A row names its `proof`: the shared conformance cases that demonstrate
   it. Per port it may name a gap: `partly`, `refused`, `missing` or `untested`, with a reason and,
   where useful, an alternative. `works` is not a legal value, and the ports a row reaches are not
   written either: they are every port without a `missing` or `refused` gap. A pack (ADR-0069) belongs
   to no port, so its row names the pack instead of a proof.
3. **Proof comes from the run.** A port's shared runner writes one line per case, after the case's
   last assertion. A skipped case writes nothing. Expected cases are read from the fixture
   directory. Proof is never committed. A capability with no shared case is proved by each port's own
   test, which writes a line under one common name (`own/<name>`).
4. **A port works when it has no gap and its run proved every case.** A missing proof with no gap
   fails. A gap whose cases all pass fails. A `partly` gap names exactly the unproved cases; `*` in a
   name stands for any text in the row's own case names.
5. **Loading a word is not having the feature.** A port that ships none of a row's generators never
   works for that row, even when every shared case passes there. It needs a gap. A row about a word
   every port only loads (`loadsOnly`) reaches no port.
6. **Users are told.** Each port ships its own gaps. Asking for a capability that is `missing` or
   `refused` by generator name, setting, metamodel word or command produces an error or warning. It
   names the capability, the port, the alternative and the public page. The build writes one message
   file per port from the list, and the port's tools read it. A test in each port asks for every such
   gap (`asks/<row>`), and its proof is required like any other. A gap may name the words that
   announce it (`tells`), or say why nothing can (`quiet`), for example when the word is valid there
   for another feature. Maven answers an unknown goal itself.
7. **New capabilities need an answer in every port, and a release waits for them.** A generator,
   project setting, metamodel type, command or conformance directory that no row names fails the
   shared gates. A final version is refused while the released commit has no successful run in all
   ports with the comparison in it. A documented gap does not block a release.
8. **Generated views.** The coverage tables of the language-differences page, the README and the
   conformance page are generated from the list. Per-port "not run" lists in test code are removed: a
   runner that skips a case reads the list. Other pages link to the generated page and do not repeat
   which port has what.
9. **Kotlin may answer `through: java`** for what it takes from Java: the loader, the build-tool goals
   and the render library. The answer is Java's, whatever Java's is. With `cases`, Kotlin takes only
   those cases from Java's run and needs its own run for the rest. No other port may use it.

A pull request judges only the ports whose tests ran for it. A change to the list runs every port.

## Consequences

- A contributor may add a capability in one language. They record the other ports as gaps and do not
  implement them.
- Changing the list runs every port.
- Some capabilities described as working become `untested` until a shared case runs.
- A release may need one dispatched full run of `local-ci`, because a push that touches one language
  runs only that language's lane.
- The check shows that a case ran and passed, not that the case is sufficient. Choosing cases remains
  a review responsibility.
- Behaviour added inside an existing generator without a new shared case is not detected.

## Alternatives considered

- **Derive support from the list of registered generators.** Registration shows that a generator
  exists, not that it behaves.
- **Read test reports only.** A test that returns early when a tool is absent is reported as a pass,
  and one test may cover many cases.
- **Commit the computed answers.** They could be edited by hand, and each change would need a second
  full run.
- **Extend the requirement ledger with a status per port.** This needs new metamodel vocabulary in
  every port for a need that is mostly this project's own. Labelled results files are the reusable
  part and can follow separately.
