- **Python `metaobjects verify` gains a `--limit` flag, and its messages now name what was checked.**
  `--limit N|all` caps advisory and warning lines per section (default 20, as in the TypeScript `meta verify`);
  errors are never truncated. The `--codegen` in-sync line names the config file and metadata directory it
  checked, and a run with `--metadata-dir` names that directory in the template-gate skip message and in
  per-generator in-sync lines. An invalid `--limit` value exits 2 with a message.
