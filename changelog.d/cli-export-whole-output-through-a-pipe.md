- **`meta export` no longer cuts its output short when it is piped.** The command exited before a
  pipe had taken all of the text, so a model of more than about 100 KB could reach the next program
  incomplete, with exit code 0. It now waits until the whole document is written. `--out <file>` was
  not affected.
