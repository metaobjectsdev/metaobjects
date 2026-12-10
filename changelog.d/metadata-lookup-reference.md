- **metadata (TypeScript): `lookupReference`, the reference facet's lookup for a loaded model.**
  Code that reads a model after load, such as a pack's model rule or generator, can now resolve a
  reference value exactly as the loader does: `System.child` and `pkg::System.child` walk to a
  child, a bare name is looked for in the referrer's own containers first, the final segment is
  typed by the kind wanted, and an inherited reference is looked up from the node that declares
  it. It returns the loader's `ReferenceMatch` (the path, or the wrong-kind node it found). The
  systems pack's hand-written resolver is gone in its favour (plan row D2). No vocabulary change.
