- **Cloudflare pack: Access applications and Pages custom domains are listed with their manual
  steps.** The pack's `unexpressed.md` names a Cloudflare Access application for each host name of
  an `app.service` that is not `@public`, with the roles that call it, and the steps that attach a
  Pages project's custom domain (production) or point a host at a preview branch's alias. It reads
  only what the model and settings already say; core's vocabulary and `metamodelVersion` are
  unchanged. Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
