- **Every port: the `[filterable-without-index]` warning covers sorting and knows `index.lookup`.** A
  field with `@sortable: true` and no index now gets the warning too. A field that an `index.lookup`
  starts with no longer gets it. The message now recommends an `index.lookup`; it used to recommend
  `@db.indexed`, which silences the warning but creates no index. You may see new warnings on fields
  you sort by. They fail nothing.
