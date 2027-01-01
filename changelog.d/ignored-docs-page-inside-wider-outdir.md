- **cli: `verify --codegen` no longer reports a git-ignored documentation page as missing when the
  docs folder sits inside another target's output directory.** The question "does the repository
  ignore this page?" was asked only of the directory that IS a documentation target's `outDir`. A
  documentation target whose `outDir` is nested inside a wider one — code into `generated/`, pages
  into `generated/docs/` — was therefore compared as ordinary code, and on a machine that never
  generated the pages every ignored one read as drift: a project reported hundreds of missing pages
  and a deployment stopped. Each file is now compared once, by the innermost output
  directory that holds it, so a nested documentation folder is exempted like any other. A page the repository commits is still
  compared — git never reports a tracked path as ignored — so an out-of-date committed page is still
  reported, and an ignored generated CODE file that is missing is still reported exactly as before.