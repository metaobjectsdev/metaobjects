- **codegen-ts-react, react: a generated form's number inputs submit numbers.** An integer,
  long, double, float or currency input submitted its text, so the generated Zod schema refused
  every value typed into it. It now submits a number. An emptied optional input is still omitted
  on create and sent as `null` on edit, never 0 or NaN, and a decimal still submits text. The fix
  for a form's ordinary inputs is in `useEntityForm`; inputs inside a nested value object, and
  numeric fields shown with another view such as `view.textarea`, are fixed in the generated
  form. Generated-output change — regenerate to pick it
  up; three-way merge preserves hand edits.

  Upgrading: upgrade `@metaobjectsdev/react` together with the generators. A form of your own
  that uses `useEntityForm` now receives a number from `form.input.<field>` for these fields, so
  remove any conversion that expects a string.
