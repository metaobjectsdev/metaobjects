- **cli: `meta` commands can run at the same time in one project.** A command that started deleted
  the temporary config copy of one already running, which then failed to load its config. A copy is
  now removed only when the process that wrote it is gone, or, when that cannot be checked (another
  container that shares the folder), when it is a day old.
