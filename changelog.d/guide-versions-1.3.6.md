- **Language guides and package READMEs now name the current release.**
  The C#, Java, Kotlin, Rust and TypeScript port guides and the Java project README
  still named 1.3.5 (8.3.5 for Java and Kotlin), one release behind the main README.
  A reader following a guide copied an old version number. All guides now name 1.3.6
  (8.3.6 for Maven). The release step (`scripts/finish-release.mjs`) now checks that
  each guide names the version its registry ships, so a stale guide blocks the tag.
