"""Records the commit it migrated for, and fails when the release says to."""
import os, sys

with open(f"/tmp/migrations-{os.getuid()}", "a") as f:
    f.write(os.environ["RELEASE_COMMIT"] + "\n")
sys.exit(os.path.exists("app/migration-fails"))
