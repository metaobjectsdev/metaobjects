- **Every language has to answer for every feature.** The capability list
  (`agent-context/shared/capabilities.yaml`) now names, per feature, the shared test cases that prove
  it, and per language only the gaps, each with a reason. "Works" cannot be written: a language works
  when its own test run passed every case. A pull request stops when a language has neither a passing
  case nor a written gap, when a written gap is out of date, or when a new generator, setting,
  command, model word or shared test folder is in no row. A final release needs one full run with that
  comparison in it. No generated output and no package behaviour changes (ADR-0078).
