# `api-contract-conformance/extended/`: an entity that extends a saved entity and adds a read view

`OrderListing` extends `Order`, declares no table of its own, and adds one read-only view
(`source.rdb @role: replica @kind: view`) and one field the view reads from another object
(`customerName`). Both objects are served, over ONE table.

The contract the generated API must honour:

- **Writes on either object go to `orders`.** A row created, changed or deleted through
  `/api/order_listings` is created, changed or deleted for `/api/orders`, and the reverse.
- **`OrderListing` reads through `v_order_listing`**, so its responses carry `customerName`;
  `Order` reads its table and does not.
- **`note` is declared again on `OrderListing` only to give it a view.** It is still the base's
  column, so it is read and written on both objects as before.
- **The added field is read-only.** A write that sends `customerName` leaves the stored
  customer as it was.

`../write-through/` covers one object with both sources. This corpus covers the same shape split
over two objects, where a generator that maps the table once per object fails.

## Files

| File | What it is |
|---|---|
| `meta.json` | `Customer`, `Order` and `OrderListing` |
| `seed.json` | the rows each scenario starts from |
| `schema.postgres.sql` | the one table per saved entity and the one view, written by the TypeScript migration helper |
| `scenarios/` | read, create, update and delete on both objects, and a write that sends the read-only field |
