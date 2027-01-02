- **python: the runtime write row check (`run_validators`) refuses out-of-enum, non-whole numeric,
  and invalid temporal values, and names the field in every type message.** Mirrors the TypeScript
  row-check parity fix: `field.enum` checks membership against `@values` by member symbol (even for
  `@intValueMap` enums, and element-wise for enum arrays); `field.int`, `field.long`, and
  `field.currency` refuse fractions, `NaN`, and `Infinity` (while still accepting whole `Decimal`
  values and int64 numeric strings); and `field.timestamp`, `field.date`, and `field.time` accept
  native Python `datetime`/`date`/`time` objects, PyMySQL `timedelta` time-of-day values, and the
  ISO/driver text forms while refusing invalid dates/times and other types. Type error messages now
  name the field (`'count' must be a number`, previously `expected number`). Generated code is
  unchanged.
