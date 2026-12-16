- **Railway pack: uploads, shared repositories and volumes (plan row W2).** An app's `source`
  setting (`repo` or `upload`) chooses between Railway's GitHub autodeploy and a `railway up` that
  the generated `deploy.sh` runs at every deploy; services that share one repository each watch only
  their own folder, so a change in one does not redeploy the others; a `resource.volume` is listed
  in `unexpressed.md` with its manual step, because the model does not say which app mounts it or
  where. Packs are TypeScript only and unpublished (ADR-0069); core's vocabulary and
  `metamodelVersion` are unchanged.
