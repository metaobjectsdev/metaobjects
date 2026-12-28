- **python (codegen): skip 4xx `ServiceRefusal` and `HTTPException` as route timer failures.**
  Generated FastAPI routes with `"timers": { "generate": true }` now pass `is_failure=_is_server_failure`
  to `open_layer(...)`, matching generated services and Java/C# routes: `ServiceRefusal` (`status < 500`)
  and `starlette.exceptions.HTTPException` / `fastapi.HTTPException` (`status_code < 500`) count as
  calls rather than failures while still propagating unchanged. Absent or `false` leaves generated code
  byte-identical.
