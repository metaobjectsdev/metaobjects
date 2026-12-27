- **`meta verify --codegen` is much faster when a file is stale, and when `outDir` is the project root.**
  With a stale file it rendered the whole project up to eleven more times, to see whether another `wire`
  setting explained the difference. It now renders only what wrote the files that differ, and nothing more
  when a file is missing or left over. It reads the recorded hashes once, and no longer walks `node_modules`
  or `.git`. The verdicts are the same.
