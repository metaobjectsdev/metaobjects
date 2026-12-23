- **TypeScript (`cli`): `meta verify --db` builds the Postgres scratch schema once per run.**
  The drift comparison and the committed-snapshot check now share one scratch catalog when both ask
  for the same expected schema; a different schema still builds its own. Results and messages do not
  change.
