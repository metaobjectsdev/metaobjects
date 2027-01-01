- **csharp: `dotnet meta init` creates the `metaobjects/` folder, and `gen` names a missing one.**
  A new C# project could run `dotnet meta init` and then `dotnet meta gen` only to be stopped by a
  metadata folder nobody had made: the codegen project answered a bare `ERR_UNKNOWN` for an explicit
  `<metadataDir>` that was not there, and the location ladder's message for the default folder did
  not name the folder's full path. `init` now makes `metaobjects/` with an empty, loadable
  `meta.app.json` to author into, as the other ports' init do. A project that declares its own
  `sources` in `.metaobjects/config.json` gets no second folder, and a folder that is already there
  is never touched, so a re-run of `init` changes nothing in it. A `gen` run whose metadata folder is
  not there now names the folder's full path and how to make it, keeping the error code the run
  already produced — no new code is invented.
