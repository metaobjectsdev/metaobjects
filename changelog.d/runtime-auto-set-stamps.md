- **java, typescript, python: runtime ObjectManager now honours `@autoSet` timestamps on single and bulk
  writes.**
  - **java (`om`, `omdb`):** `ObjectManager` and `ObjectManagerDB` now recognise `@autoSet: onCreate`
    and `@autoSet: onUpdate` (including inherited fields and `field.date` / `field.time` /
    `field.timestamp`) on `createObject`, `createObjects`, `updateObject`, and both collection and
    filtered `updateObjects`. Both `onCreate` and `onUpdate` are stamped with one shared instant on
    create (overriding caller values); updates preserve `onCreate` (omitting it from the `UPDATE`
    `SET` list) and stamp `onUpdate`. The legacy `auto` attribute (`create` / `update`) keeps
    working unchanged.
  - **typescript (`runtime-ts`):** `ObjectManager` now stamps `@autoSet: onCreate` and `onUpdate`
    on `create` and `createMany` (overriding caller values), drops `onCreate` and stamps `onUpdate`
    on `update`, `updateMany`, and `guardedUpdate`.
  - **python (`metaobjects.runtime`):** `ObjectManager` now exposes bulk `create_many`, stamping
    `@autoSet: onCreate` and `onUpdate` with one shared UTC instant across the batch inside a
    transaction (matching `create`, `update`, and `update_many`).
