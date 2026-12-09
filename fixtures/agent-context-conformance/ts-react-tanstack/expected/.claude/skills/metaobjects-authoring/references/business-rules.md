# Business rules: lifecycles, commands and queries

A status, state or stage enum whose values change only by allowed moves is a lifecycle:
declare each move as a `transition.action` child of that `field.enum` (`from`, `to`, an
optional `condition`). A named action someone runs (approve, vote, withdraw) is an
`operation.command` in an `api.operational`, and a named read an `operation.query`; each
carries a permission point. The model says which moves are legal and where a decision is
needed; the body of the rule stays code. `verify` checks the lifecycle (every state
reachable) in TypeScript, C#, Java, Kotlin, Python and Rust. The `service` generators of
TypeScript and Rust enforce it at run time (`meta init --with-services` wires the TypeScript
ones); on the other ports the model is declared and verified, and the guard is yours to write. The vocabulary is experimental (ADR-0066); see
`docs/features/business-rules.md` for the full shape.

```yaml
- field.enum:
    name: status
    values: [open, passed, declined, withdrawn]
    default: open
    children:
      - transition.action: { name: pass, from: [open], to: passed }
      - transition.action: { name: decline, from: [open], to: declined }
      - transition.action: { name: withdraw, from: [open], to: withdrawn }
```

Hand-writing a guarded `UPDATE ... WHERE status = 'open'` or a list of allowed moves is the
sign a lifecycle is undeclared.
