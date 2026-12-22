- **`meta validate <Object> [file]` (preview): check JSON against the model from a shell script.** This
  is the one new command in this patch, in the Node CLI only. It reads one document from a file or
  stdin, or one per line with `--jsonl`, and holds it to the rules the model declares for the object,
  in the TypeScript port's wire form. Each problem is one `<file>:<line>: <path>: <reason>` line on
  stderr; the exit code is 0 for valid, 1 for invalid and 2 when nothing was checked, such as an unknown
  object name. See [Business rules](docs/features/business-rules.md#the-same-rules-from-a-shell-script).
