#!/usr/bin/env bash
# Appends one event to the log. This is the "other program": a shell script that shares no
# code with the server and writes the file the server reads. The line it writes is the
# RunEvent declared in metaobjects/meta.runlog.yaml; schema/schemas/runlog/RunEvent.schema.json
# is the same shape as JSON Schema, for a check in a language MetaObjects has no port for.
#
#   bin/record-event.sh <log-file> <run-id> <job> started
#   bin/record-event.sh <log-file> <run-id> <job> finished <exit-code>
set -euo pipefail

log=$1 run_id=$2 job=$3 kind=$4
at=$(date -u +%Y-%m-%dT%H:%M:%SZ)

mkdir -p "$(dirname "$log")"
if [ "$kind" = finished ]; then
  printf '{"runId":"%s","job":"%s","kind":"finished","at":"%s","exitCode":%d}\n' "$run_id" "$job" "$at" "${5:-0}" >> "$log"
else
  printf '{"runId":"%s","job":"%s","kind":"%s","at":"%s"}\n' "$run_id" "$job" "$kind" "$at" >> "$log"
fi
