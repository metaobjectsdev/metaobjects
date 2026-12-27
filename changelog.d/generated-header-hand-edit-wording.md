- **The note at the top of a generated TypeScript file is now true for both `verify.handEdits` settings:**
  "A hand edit is merged, but meta verify --codegen reports it, and fails on it if verify.handEdits is fail."
  The 1.4.0 candidates up to rc.5 said that it fails unless the project allows hand edits, which is not the
  default for an existing project. The default has not changed, and a file with the earlier note is still
  recognised. Generated-output change: regenerate to pick it up; three-way merge preserves hand edits.
