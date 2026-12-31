- **runtime-ts: Hono 5 is accepted beside Hono 4.** The optional `hono` peer range is now
  `>=4.0.0 <6.0.0`. With the old range, `npm i hono @hono/node-server @metaobjectsdev/runtime-ts …`
  in a project that already had the CLI could run without end, because npm swapped Hono 5 and
  Hono 4 for each other. `meta gen --list` and `meta eject` print the new range. An operation that
  returns no value still answers an empty JSON body on Hono 5, where `c.json(undefined)` throws.
