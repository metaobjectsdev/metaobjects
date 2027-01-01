- **A tool tells you when your language does not have a feature.** Asking for a generator, a command,
  a setting or a model word that works in another language but not in yours now gives a message in
  every language. It names the feature and your language, says where it works and what to do instead,
  and links to its row on the public page. Before, some of these were ignored without a word, for
  example `"libraries"` in `.metaobjects/config.json` with the Maven plugin (ADR-0078).
  - An unknown generator or command was already an error. The text is now specific.
  - A setting or a model word that has no effect in your language gives a warning. The settings that
    already stopped a build (`tenancy`, `api.rowCheck`) still stop it.
