- **codegen-ts-react: a create form is checked against the fields it shows.** A required field the
  form leaves out (`@formExclude`, a credential, an assigned primary key) made every create fail
  in the browser with no message. The form's create check now covers only the fields it holds,
  and the cross-field rules that read only those. The server's check is unchanged: it still
  refuses a create without the field, and the generated form's doc comment names each one.
  Generated-output change — regenerate to pick it
  up; three-way merge preserves hand edits.

  Upgrading: when a form's doc comment lists fields under "Not shown here", add their values in
  `onSubmit` before you send the create.
