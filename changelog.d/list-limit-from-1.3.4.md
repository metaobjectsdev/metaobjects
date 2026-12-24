- **Coming from 1.3.4: a generated list route refuses `?limit=` above 1,000.** Since 1.3.5 it answers
  `400 limit_too_large` unless `api.pagination.maxLimit` is set higher (see the 1.3.5 entry).
