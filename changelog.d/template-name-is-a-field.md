- **A template name must be a field of the data.** This holds in all six languages, for Mustache and
  for Jinja. A map offers its keys, and an object offers what its own classes declare; any other name
  is absent, so printing it raises `ERR_VAR_NOT_ON_PAYLOAD` and a section over it is false. **Check
  your Jinja templates:** a method call on a payload value, such as `{{ name.upper() }}` or
  `user.items()`, is now refused by the render and reported by `verify`. Use a filter
  (`{{ name | upper }}`) or put the value in the payload. A filter or test name must be a registered
  one. See `docs/features/templates-and-payloads.md`.
