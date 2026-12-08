- **C#: tests pin parent-relative dotted reference-facet values.** A value such as
  `..::Parcels.api` resolves its owner from the declaring package, and one naming another type or
  no node is refused (`ERR_REF_WRONG_KIND`, `ERR_REF_UNRESOLVED`). Tests only; no behaviour,
  public API or generated-output change.
