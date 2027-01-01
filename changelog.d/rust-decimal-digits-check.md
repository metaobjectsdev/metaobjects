- **Rust: a decimal is checked against its `@precision` and `@scale`.** A value with more digits than
  the field holds reached the database, which rounded or refused it. The generated input check now
  answers `400 validation` and names the field.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
