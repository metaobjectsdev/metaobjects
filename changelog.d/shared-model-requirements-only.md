- **A project that has written only requirements can publish them as a shared model.** On a model
  with no object, `meta gen` stopped before any generator ran, so `sharedModelFile()` with
  `requirements: true` wrote nothing and the run still exited 0; `meta verify --codegen` could not
  see an out-of-date artifact either. Generators that need no entity now run on such a model, and
  the drift gate covers what they write. The generators that render entities still write nothing,
  and a run that generates nothing still says "No entities to generate". `metaobjects gen` (Python)
  already published such a model but printed that warning beside the files; it no longer does.
