- **Java (`codegen-spring`): `mvn metaobjects:eject` hands over the text of an enum declaration.**
  `dto`, `value-object` and `output-parser` now copy `SpringEnumWriter`, which writes every enum
  those generators emit: a shared enum's own file and an enum nested in a record. Before, the text
  stayed in the packaged `SpringTypeMapper`, so an owned generator could not change it. Generated
  output is unchanged. `SpringTypeMapper.writeEnumDeclaration` is deprecated and still works, so a
  copy ejected earlier compiles as it is.
