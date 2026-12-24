- **C#: a list can be limited to the fields you mark sortable.** By default a generated C# list sorts on
  every scalar field that is not a credential, and a sort on a column with no index reads the whole
  table. With `new RoutesGenerator { Sort = RoutesSort.Declared }` it accepts only fields with
  `@sortable: true`, or `@filterable: true` and no `@sortable`, and answers any other with
  `400 invalid_sort`, as the TypeScript routes do. The default is unchanged.
