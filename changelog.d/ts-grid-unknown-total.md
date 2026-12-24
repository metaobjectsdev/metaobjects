- **tanstack: a grid no longer treats a total of 0 as known while it is loading.** A generated
  grid hook returns `rowCount: 0` until the first response, and `<EntityGrid>` took that as the
  real total. While `isLoading` is true it now treats a `rowCount` of 0 as not known yet: a user
  who has paged forward keeps the pager, which reads "Total unknown" until the page arrives. A 0
  after loading is still a real 0. `rowCount` also accepts `undefined`, for a grid whose state you
  own. Generated code does not change.
