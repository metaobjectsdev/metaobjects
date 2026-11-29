# `api-contract-conformance/key-types/` — keys that are not an integer sequence

Cross-port REST contract for the generated CRUD routes of an entity whose primary key is not a
single sequence-generated integer. Three entities, each with a client-assigned key
(`identity.primary @generation: assigned`):

| Entity | Key | Path |
|---|---|---|
| `Device` | `field.uuid` `id` | `/api/devices/{uuid}` |
| `Country` | `field.string` `code` (a natural key, `@maxLength: 3`) | `/api/countries/{code}` |
| `Level` | `field.int` `rank` | `/api/levels/{rank}` |

## The contract

For each entity: list returns the seeded rows; GET by key returns the row; GET of a key no row
holds is `404 {"error": "not_found"}`; `POST` with the key in the body is `201` and the row reads
back; `PATCH` by key changes a non-key field; `DELETE` is `204` and a later GET and a second
DELETE are `404`.

The `invalid_id` `400` refusal is deliberately not here: it is part of the REST standard work the
Java, Kotlin and Python ports have not landed.

## Files

```
key-types/
├── README.md
├── meta.json         # Device, Country, Level
├── seed.json         # two rows each, keyed by table name
└── scenarios/        # <entity>-list, -get-by-id, -get-missing, -create-patch-delete
```

Generated lane only: what is under test is whether each port's GENERATOR emits routes that parse,
bind and address a uuid, string or int key, which a hand-rolled reference server would satisfy by
construction.
