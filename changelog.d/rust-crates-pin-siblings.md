- **The four Rust crates require each other at exactly their own version.** A crate asked for
  its sibling crates at that version or newer, so `cargo` could pair it with a later patch it was
  never built against. The publish check on `main` did exactly that once 1.3.2 was on crates.io,
  and failed. The crates are released together, and now resolve together.
