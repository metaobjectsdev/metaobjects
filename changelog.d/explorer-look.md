- **The model explorer has a new look, in every port.** The menu is a steel-blue rail on the left at every
  width, and a drawer behind a Menu button on a phone. Pages are light with white cards. Light is now the
  default whatever the device prefers; dark comes only from the toggle, which the browser remembers. Text
  is at least 12px (13px on a phone), and a printed page is always light and leaves the menu out. The
  three typefaces are embedded in `explorer.css` with their licence (SIL OFL 1.1), so a site still opens
  offline; the file grows by about 200 KB. Generated-output change — regenerate to pick it up; three-way
  merge preserves hand edits.

  Upgrading: a project that ejected `docs-site` keeps its own copy and its present look, and need do
  nothing. To take the new look, run `meta eject docs-site --force` and carry your edits into the new
  copy. Take the templates, CSS and JS together: the Menu button is in `explorer-head.mustache`, and a
  phone has no menu without it.
