- **Generated forms compile with view groups and a component map, and have every part a form needs.**
  `formFile({ componentMap })` wrote a syntax error in a model with view groups, and for the input
  of an operation, so an app with its own parts could not use them. Those forms now compile, for
  create, update and operation inputs. Generated-output change — regenerate to pick it up; three-way
  merge preserves hand edits.
  - `formFile({ guided })`: plain messages made from the model, a list of the fields that need a fix with a
    link to each, a Cancel button (`onCancel`), an answer when nothing has changed, an edit that sends
    only what changed, test ids (`testId`) and a mark on optional fields (`optionalMark`), all drawn with the
    app's own parts. `<MetaForm>` takes the same props. Set them for the whole app in
    `defineScreens({ form })` and replace any sentence in `words`.
  - `formFile({ inputs })` makes a form for a value object that is the input of an operation the app declares
    with a word of its own.
  - A page that only shows a record no longer loads `react-hook-form` when its form is loaded on demand: first load
    122 to 101 KB with Vite (gzipped), 132 to 111 KB with Bun. New entries `@metaobjectsdev/react/record` and
    `@metaobjectsdev/react/form`; `splitFormLibrary: true` in `metaobjects.config.ts` makes generated files use the
    first, which Bun needs. `@metaobjectsdev/react` still exports everything.
  - Angular (source only): `angularFormFile({ guided, inputs })` and `barrel({ inputs })`.

  Upgrading: nothing to do. A form that parsed before keeps its exact text until you set an option. A form
  with a component map that did not compile is written as a guided form; `guided: false` turns that off.
