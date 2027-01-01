- **An entity named `Record` generates TypeScript that compiles, and the Python `pydantic`
  extra brings `email-validator`.**
  - **TypeScript.** A local type named `Record` — declared by an entity file, or imported as
    `type Record` by the queries and service modules — shadows TypeScript's built-in
    `Record<K, V>` utility, and `tsc` failed the generated tree with TS2315 ("Type 'Record' is
    not generic"). Modules for an object named `Record` now write the identical index signature
    (`{ [key: string]: unknown }`) where they wrote `Record<string, unknown>`: a `field.map`
    column's `.$type<>`, the queries update path, and the service layer's loose row shapes,
    transition map and `Db` alias. Generated output for every other entity name is unchanged.
  - **Python.** A generated field with `@stringFormat: email` is typed pydantic `EmailStr`,
    which imports `email-validator` when the class is defined, and `pip install
    "metaobjects[pydantic]"` did not bring it — the generated sign-in code failed at import.
    The extra is now `pydantic[email]>=2.8`, so the documented install runs it out of the box.