# `groups/` — view groups and view validators on generated CRUD routes

Gates how the generated create, PATCH and PUT routes honour reserved `group.views`
(`create` and `update`, ADR-0075) and validators declared under `view.*` across all six
ports. Generated lane only: a hand-written server would implement its own field list.

## Model

`meta.json` (`acme::groups`) declares:

- **`Contact`** — declares `create` (`[name, email.entry, note]`), `update`
  (`[email.entry, note.tagged]`), and `review` (`[name, email.corpOnly]`), plus
  `internalCode` outside every write group. `email.entry` carries a `validator.regex`,
  `note.tagged` carries `validator.length @min: 5`, and `email.corpOnly` carries a
  stricter `validator.regex` that only `review` names.
- **`BaseRecord`** (abstract) — declares `create` (`[categoryId, title, tag.slug]`) and
  `update` (`[tag.slug]`), where `tag.slug` carries a `validator.regex`, plus
  `internalFlag` outside both groups.
- **`Article`** (`extends BaseRecord`) — inherits both groups and adds `internalNote`
  outside them.
- **`ArticleListing`** (`extends Article`) — an extended object sharing `Article`'s table
  with a read view `v_article_listing` and a derived `categoryName`; inherits `create` and
  `update` through `Article`.
- **`PlainNote`** — declares no groups and no view validators; behaves unchanged.

## Scenarios

| File | Verifies |
|---|---|
| `field-outside-group-dropped.yaml` | A declared field outside `create` or `update` is known and dropped (including a required field sent as `null` on PATCH); an undeclared key stays `400 unknown_fields`. |
| `view-validator-refuses.yaml` | View validators on `create` and `update` views refuse with `400 validation` and the cross-port `issues`; a validator on `update` only (`note.tagged`) does not refuse `create`. |
| `other-group-view-validator-does-not-refuse.yaml` | A validator on a view named only by another group (`review` → `email.corpOnly`) is a form check and never refuses `POST` or `PATCH`. |
| `inherited-group.yaml` | `Article` and extended `ArticleListing` inherit `BaseRecord`'s `create` and `update` groups and view validators through resolving accessors, dropping fields outside the inherited group. |
| `object-without-groups.yaml` | `PlainNote` (no groups) keeps unchanged create, PATCH and `unknown_fields` behaviour. |
