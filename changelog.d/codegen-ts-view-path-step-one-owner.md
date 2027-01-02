- **codegen-ts: unify view path step resolution under one owner.** Database view generation
  (`extract-view-spec.ts`) now resolves every `@via` step through a single owner (`resolvePathStep`),
  fixing five model shapes that previously generated views with wrong numbers (and no error),
  including Cube path steps of shapes A and B resolved through `walkViaPath`:
  - **Declared to-many self-reference (shape A):** counting a to-many relationship on an entity with
    a self-referencing FK (for example `Node` with `parentId -> Node` and `children`
    `@cardinality: many` via `Node.children`) joined the parent row instead of its children.
  - **Declared to-many on mutually referencing entities (shape B):** counting a to-many relationship
    when both entities hold FKs to each other (for example `Order.pinnedNoteId -> Note` and
    `Note.orderId -> Order`, counting via `Order.notes`) joined only the forward FK instead of all
    child rows.
  - **One-step `origin.first` with `@via` on mutually referencing entities or self-references
    (shape C):** picking the latest row with a declared or backward one-step `@via` (for example
    `Order.notes` when `Order` also holds `pinnedNoteId -> Note`) ignored `@via` and returned the
    forward FK row (and refused self-references as ambiguous); `origin.first` without `@via` keeps
    its existing first-key-wins behaviour.
  - **Two inherited backward hops with the same step name from different levels (shape D):** an
    extending entity on a shared table inheriting two backward counts over different FKs with the
    same step name (for example `Gold` extending `Vip` extending `Account`, inheriting
    `Account.notes` over `accountId` and `Vip.notes` over `vipId`) merged both into one join and
    returned identical numbers for both columns.
  - **Inherited count on a shared table when the child references both base and extending entity
    (shape E):** an extending entity sharing its base's table (for example `Vip` extending `Account`
    on `accounts`, with `Note` holding both `accountId -> Account` and `vipId -> Vip`) joined the
    inherited `Account.notes` count on `vipId` instead of keeping `accountId`.

  The next `meta migrate` replaces affected views automatically. Generated-output change —
  regenerate to pick it up; three-way merge preserves hand edits.
