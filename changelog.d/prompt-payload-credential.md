- **core (all six ports), breaking check: a declared prompt may not send a secret field to an LLM.** A
  `template.prompt` whose `@payloadRef` object reaches a credential field (`@secret: true`, or the deprecated
  `view.password`) no longer loads: `ERR_PROMPT_PAYLOAD_CREDENTIAL` names the prompt, the credential and the path in
  the payload that carries it. The rule follows inherited fields, nested objects and maps at any depth, and the
  field a payload value is copied from (`origin.passthrough`, `origin.first`, and an `origin.aggregate` `min`,
  `max`, `collect` or currency `sum`). It does not follow a derived value (`origin.computed`, `origin.function`,
  `count`, `avg`), and it does not cover `template.output`. No vocabulary was added.

  Upgrading: a model that breaks the rule fails to load, so `gen`, `verify` and every other command stop on it.
  Take the field named in the message out of the prompt's payload. If the prompt needs to know that a secret is
  set, declare a boolean with `origin.computed` instead. If the field is not a secret, remove its `@secret` or
  `view.password` mark. There is no setting that turns the check off.
