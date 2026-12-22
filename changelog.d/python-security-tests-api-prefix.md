- **Python: `security_tests_generator` honors the project's `apiPrefix`.** The `api_prefix`
  argument now defaults to `None`, so the prefix from `.metaobjects/config.json` applies unless
  you pass one. Before, the generator used a fixed default prefix, so projects with a different
  `apiPrefix` got security tests that targeted the wrong paths. Generated-output change for
  projects that set a non-default `apiPrefix`: regenerate to pick it up.
