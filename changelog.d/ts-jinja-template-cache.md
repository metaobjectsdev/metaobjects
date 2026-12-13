- **TypeScript: rendering a Jinja template again is 6 to 9 times faster, with the same output.** Every
  render parsed and compiled its template and each template it includes. The compiled form is now
  kept by template text, at most 256 of them, the one used longest ago going first. Over the shared
  Jinja cases a render went from 125-178 µs to 14-24 µs. The provider, the format's escaping and the
  payload are still each render's own. A syntax error in a template that is included by a name
  worked out at run time is now thrown by `render`; before, `render` returned `null` and the error
  was raised later, outside the caller.
