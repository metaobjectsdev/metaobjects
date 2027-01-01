- **codegen-ts: commands on write-through entities read back through the read view.** Generated
  declared commands (`operation.command` answering their target entity) and derived transition
  commands in `serviceFile()` now read the answered row back through the entity's replica view
  inside the same write transaction (keeping the initial `loadForWrite` lock on the base table, and
  falling back to the base table when the view excludes the row), matching `create` and `update`.
  Generated Fastify and Hono service transports serialize those answers with `<entity>WriteToWire`.
  Objects without a read view generate byte-for-byte unchanged output. Generated-output change —
  regenerate to pick it up; three-way merge preserves hand edits.
