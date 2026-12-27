- **Grid list state survives a hash screen address (`@metaobjectsdev/runtime-web`).** In an app
  whose screens live after the `#` (`/#/authors`), filtering, sorting or paging a list dropped the
  part after the `#`, and a reload or a shared link opened the wrong screen. Two faults, both
  fixed: `browserAddress().current()` did not report `window.location.hash`, and `addressState()`
  split the address at the first `?` wherever it sat, so a write rebuilt the address without the
  screen — or with the list's parameters inside the hash. Now `current()` reports the hash too, and
  `addressState()` puts the list's own parameters in the query before the `#` and keeps the hash at
  the end byte for byte; a `?` inside the hash is part of the hash, not a query separator. A reload
  and a shared link reopen the same screen with the same list. `webOpen`'s address parsing cuts at
  the first `#`, so a hash never leaks into a record key or a filter value. Addresses without a `#`
  stay byte for byte as they are, and no new option or public name is added.