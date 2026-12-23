- **Java (`codegen-spring`): the value-object generator can write `toBuilder()`.** Set
  `<emitToBuilder>true</emitToBuilder>` in its `<args>` and each generated value-object record that
  has a `builder()` also has `toBuilder()`, a builder that starts from the record's own values. Off
  by default, and generated output is unchanged when it is off. A record with a component named
  `toBuilder` keeps its `builder()` and gets no copy method.
