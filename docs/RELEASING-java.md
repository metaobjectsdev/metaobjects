# Releasing the Java line to Maven Central

_Written from the **7.0.0** release (first publish from the consolidated
reactor at `server/java/`, 2026-05-27)._

## Companion doc

[`docs/RELEASING.md`](RELEASING.md) is TS / npm — different tooling, auth,
and gotchas. Each language ecosystem gets its own guide per the policy
documented there. A Java release is tagged `java-v<maven-version>`, by the
release command.

**After any release, walk [`RELEASING-docs-checklist.md`](RELEASING-docs-checklist.md)** —
it lists every doc + website (this repo, metaobjects.dev, metaobjects.com) whose version
references must be refreshed.

## What gets published

The reactor (`server/java/pom.xml`) lists 13 publishable modules; with the parent
POM (`com.metaobjects:metaobjects`) that is 14 artifacts on Central. As of
7.0.0 the reactor explicitly **excludes** `archetype` and `examples` — they
were aggregator entries but not consumer-facing dependencies, and keeping
them in the reactor required `-pl` exclusions that didn't transitively
cover `examples/*` sub-modules under Maven 3.6.3. They still exist as
source directories (for scaffold + sample purposes) — just not built by
the reactor and not deployed.

| Module dir | Maven coords (`com.metaobjects:*`) |
|---|---|
| `metadata/` | `metaobjects-metadata` |
| `codegen-base/` | `metaobjects-codegen-base` |
| `codegen-spring/` | `metaobjects-codegen-spring` |
| `codegen-kotlin/` | `metaobjects-codegen-kotlin` |
| `codegen-plantuml/` | `metaobjects-codegen-plantuml` |
| `render/` | `metaobjects-render` |
| `metadata-ktx/` | `metaobjects-metadata-ktx` |
| `om/` | `metaobjects-om` |
| `omdb/` | `metaobjects-omdb` |
| `omdb-ktx/` | `metaobjects-omdb-ktx` |
| `core-spring/` | `metaobjects-core-spring` |
| `maven-plugin/` | `metaobjects-maven-plugin` |

## Prerequisites (one-time, per machine)

The reactor's `release` profile uses:

1. **Central Portal credentials.** Get a User Token from
   <https://central.sonatype.com/account>. Add to `~/.m2/settings.xml`:

   ```xml
   <servers>
     <server>
       <id>central</id>
       <username>YOUR_USER_TOKEN_NAME</username>
       <password>YOUR_USER_TOKEN_VALUE</password>
     </server>
   </servers>
   ```

   `<id>central</id>` must match `publishingServerId` in the reactor pom's
   `central-publishing-maven-plugin` config.

2. **GPG signing key.** Maven Central requires signed JARs. The key used
   for 7.0.0 was generated batch-mode with `%no-protection` (no passphrase
   — operationally simplest; rotate via the revocation cert if it ever
   leaks). Generate with:

   ```bash
   cat > /tmp/gen.txt <<'EOF'
   %no-protection
   Key-Type: RSA
   Key-Length: 4096
   Key-Usage: sign
   Subkey-Type: RSA
   Subkey-Length: 4096
   Subkey-Usage: encrypt
   Name-Real: Douglas Mealing
   Name-Email: doug@dougmealing.com
   Expire-Date: 5y
   %commit
   EOF
   gpg --batch --generate-key /tmp/gen.txt && rm /tmp/gen.txt
   ```

   Upload the public half to all three keyservers Sonatype validates against:

   ```bash
   FP=<your-key-fingerprint>
   gpg --keyserver hkps://keys.openpgp.org      --send-keys $FP
   gpg --keyserver hkps://keyserver.ubuntu.com  --send-keys $FP
   gpg --keyserver hkps://pgp.mit.edu           --send-keys $FP
   ```

   Then back up `~/.gnupg/` + the revocation certificate in
   `~/.gnupg/openpgp-revocs.d/$FP.rev` to an offline location. **If you
   lose the secret key, the next release needs a new key + you lose
   key-continuity with prior releases.**

3. **GPG passphrase in settings.xml** — even when the key has no
   passphrase, the reactor pom interpolates `${gpg.passphrase}` so an
   empty property is required:

   ```xml
   <profiles>
     <profile>
       <id>gpg-credentials</id>
       <activation><activeByDefault>true</activeByDefault></activation>
       <properties>
         <gpg.passphrase></gpg.passphrase>
         <gpg.keyname>YOUR_KEY_FINGERPRINT</gpg.keyname>
       </properties>
     </profile>
   </profiles>
   ```

   For keys WITH a passphrase, drop the value in between the tags. CI-style
   `-Dgpg.passphrase=...` on the command line also works but is visible
   to process listings.

4. **`groupId` ownership.** `com.metaobjects` is already verified for the
   user token from steps 1–3. Verify in the Central Portal UI under
   Namespaces if you ever need to re-check.

## Procedure for a new release

### 1. Land all in-scope work on `main`

Confirm `main` is at the tip you want to release from, and run the full
reactor test suite — it should be green. (The `provider-extension-*`
conformance failures that the 7.0.0 release worked around with
`-DskipTests` were fixed during 7.1.0 prep.)

### 2. Bump versions across the tree

```bash
cd server/java

# Reactor poms — versions:set only touches modules in <modules>.
mvn versions:set -DnewVersion=7.X.Y -DgenerateBackupPoms=false

# Non-reactor poms (integration-tests*, archetype, examples/*) declare
# <parent> refs and need a sed pass:
for f in integration-tests/pom.xml integration-tests-kotlin/pom.xml \
         archetype/pom.xml examples/pom.xml examples/basic-example/pom.xml \
         examples/osgi-example/pom.xml examples/shared-resources/pom.xml \
         examples/spring-example/pom.xml; do
  [ -f "$f" ] && sed -i 's|<version>PREV-VERSION</version>|<version>7.X.Y</version>|' "$f"
done

# The website showcase's JVM project (examples/showcase/jvm/pom.xml) lives OUTSIDE
# server/java and pins the version as a PROPERTY, not a <parent>, so neither the
# reactor walk nor the sed loop above reaches it. Miss it and the showcase quietly
# regenerates against the PREVIOUS release's plugin.
sed -i 's|<metaobjects.version>PREV-VERSION</metaobjects.version>|<metaobjects.version>7.X.Y</metaobjects.version>|' \
  ../../examples/showcase/jvm/pom.xml

# Verify zero stragglers:
grep -rln '<version>PREV-VERSION<' . --include='pom.xml'   # should be empty
scripts/check-pom-versions.sh                              # gates every non-reactor pom
```

Commit the bump on `main`:

```bash
git add server/java
git commit -m "release(java): bump version to 7.X.Y"
git push origin main
```

### 3. Local smoke build

```bash
cd server/java && mvn clean verify
```

All 13 publishable modules should reach SUCCESS with the full test suite green. Use `verify`, not
`install`: a reactor build needs no installed artifacts. `.mvn/maven.config` redirects a local
`install` to the checkout-private `server/java/.m2/repository`, so it no longer reaches the shared
`~/.m2`; an explicit `-Dmaven.repo.local=` still overrides that.

### 4. Publish the release

On the owner's yes ([RELEASING.md](RELEASING.md#the-owners-yes)), run the release command. For
Maven Central alone:

```bash
node scripts/publish-release.mjs <npm-version> --owner-yes <npm-version> --only maven
```

It starts `publish-java.yml`, which does the upload, publishes that run's deployment and pushes
`java-v7.X.Y`. Do not tag by hand. A local `mvn deploy` is not part of a release: the command
publishes only the deployment its workflow run names, so a local upload stays unpublished at
Central.

### 5. What the workflow deploys

`publish-java.yml` runs `mvn -B -Prelease deploy -DskipTests`. The tests are not run again: the
workflow first checks that they are green for this commit (`scripts/check-release-ci.mjs`).

What the deploy does:

- Activates the `release` profile (`-Prelease`).
- Includes all 13 reactor modules (no `-pl` exclusions needed since
  archetype/examples are out of `<modules>`).
- Generates javadoc + sources jars for each module. **Kotlin modules use
  `dokka-maven-plugin` to produce javadoc** (added to each Kotlin pom
  during 7.0.0 prep) — `maven-javadoc-plugin` alone scans Java only and
  Central rejects deployments with missing javadoc jars.
- Signs every artifact via `maven-gpg-plugin`.
- Stages to the Central Portal via `central-publishing-maven-plugin`.
- Because `autoPublish: false` + `waitUntil: validated` (owner decision 2026-12-23), the plugin
  waits until Central has VALIDATED the uploaded bundle and then returns — the artifacts are
  **not live yet**.

Wall time: typically 1–3 min for the build + a few minutes waiting on Central's
validation. **A successful run means the bundle is uploaded and validated —
NOT live.** `scripts/publish-release.mjs` then publishes the deployment; only then
are the artifacts live and irreversible.

### 6. Verify on Central

`scripts/publish-release.mjs` waits for this by itself. To look by hand:

```bash
curl -s https://repo.maven.apache.org/maven2/com/metaobjects/metaobjects-metadata/maven-metadata.xml \
  | grep -E '<latest>|<release>'
# Expected:
#   <latest>7.X.Y</latest>
#   <release>7.X.Y</release>

curl -sI https://repo.maven.apache.org/maven2/com/metaobjects/metaobjects-metadata/7.X.Y/metaobjects-metadata-7.X.Y.jar | head -1
# Expected: HTTP/2 200
```

### 7. Post-release: bump to next SNAPSHOT

```bash
cd server/java
mvn versions:set -DnewVersion=7.X.Z-SNAPSHOT -DgenerateBackupPoms=false
# Same sed pass for non-reactor poms (step 2):
for f in integration-tests/pom.xml integration-tests-kotlin/pom.xml \
         archetype/pom.xml examples/pom.xml examples/basic-example/pom.xml \
         examples/osgi-example/pom.xml examples/shared-resources/pom.xml \
         examples/spring-example/pom.xml; do
  [ -f "$f" ] && sed -i 's|<version>7.X.Y</version>|<version>7.X.Z-SNAPSHOT</version>|' "$f"
done
sed -i 's|<metaobjects.version>7.X.Y</metaobjects.version>|<metaobjects.version>7.X.Z-SNAPSHOT</metaobjects.version>|' \
  ../../examples/showcase/jvm/pom.xml
git add server/java ../../examples/showcase/jvm/pom.xml
git commit -m "chore(java): bump to 7.X.Z-SNAPSHOT post-7.X.Y"
git push origin main
```

## Lessons from the 7.0.0 publish

These are the actual non-obvious gotchas that surfaced during the first
deploy from the consolidated reactor:

- **`-pl '!examples'` does NOT transitively exclude `examples/*` children
  under Maven 3.6.3.** Either list every child explicitly
  (`-pl '!examples,!examples/basic-example,!examples/osgi-example,...'`)
  or remove the offending modules from the reactor entirely. 7.0.0 went
  with the latter — `archetype` and `examples` are no longer in the
  reactor's `<modules>` list.

- **Kotlin modules need Dokka for the javadoc jar.** Central's validation
  rejects any artifact without a javadoc.jar. `maven-javadoc-plugin` only
  scans Java sources, so Kotlin-only modules (`metadata-ktx`,
  `codegen-kotlin`, `omdb-ktx`) produce no jar without a Kotlin doc
  generator. `dokka-maven-plugin` (bound to the `package` phase via the
  `javadocJar` goal) fills the gap. Each of the three Kotlin modules has
  this plugin in their pom.

- **`-DskipTests` is no longer needed (fixed in 7.1.0).** The
  `provider-extension-*` conformance failures the 7.0.0 release skipped
  tests to avoid were greened during 7.1.0 prep, and the 7.1.0 deploy ran
  the full reactor test suite clean.

- **`autoPublish: false` is the standing configuration now** (owner decision 2026-12-23).
  `mvn deploy` uploads the signed bundle and stops at validated; `scripts/publish-release.mjs` publishes the deployment on the owner's yes, so
  the workflow alone can never make anything public. (History: while `autoPublish: true` was in place, artifacts went LIVE
  right after `BUILD SUCCESS` and could not be deleted; the old "temporarily flip
  `autoPublish` to `false` for a review window" recipe in this file is what became the
  permanent configuration.)

- **Central reads from `repo.maven.apache.org` shortly after publish.** The plugin now waits
  only for `validated`, so the post-deploy `curl` verification (step 6) can answer 404 for a
  few minutes after the deployment is published — wait, then verify. (With the old
  `waitUntil: published` the plugin blocked until the artifacts were visible there, so the
  curl returned 200 immediately.) If you skip `waitUntil`, you'd need to wait a few minutes
  before verifying.

- **Maven Central rejects empty javadoc.jars structurally.** A common
  workaround for Kotlin/no-Java modules is to attach an empty
  `-javadoc.jar` via `maven-jar-plugin` with `<forceCreation>true</forceCreation>`.
  We didn't test whether Central accepts that today — we went with Dokka
  for proper docs instead.
