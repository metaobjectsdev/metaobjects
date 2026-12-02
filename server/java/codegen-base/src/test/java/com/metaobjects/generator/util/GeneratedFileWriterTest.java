package com.metaobjects.generator.util;

import com.metaobjects.generator.GeneratorException;
import org.junit.Test;
import org.junit.Rule;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * The marker floor: codegen-concepts §7's "the generator will not silently eat your work",
 * which these ports were not implementing at all.
 */
public class GeneratedFileWriterTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static final String GENERATED_BODY =
        "/** GENERATED — REST controller for Council. */\npublic class X {}\n";

    @Test
    public void writesWhenThePathIsNew() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("nested/dir/X.java");

        assertEquals(GeneratedFileWriter.Outcome.WRITTEN,
            GeneratedFileWriter.write(out, GENERATED_BODY));
        assertEquals(GENERATED_BODY, Files.readString(out));
    }

    @Test
    public void overwritesItsOwnOutput() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("X.java");
        GeneratedFileWriter.write(out, GENERATED_BODY);

        String fresh = "/** GENERATED — REST controller for Council. */\npublic class X { int y; }\n";
        assertEquals(GeneratedFileWriter.Outcome.WRITTEN,
            GeneratedFileWriter.write(out, fresh));
        assertEquals(fresh, Files.readString(out));
    }

    @Test
    public void refusesAFileWithNoMarker_andLeavesItExactlyAsFound() throws Exception {
        // The defect this closes: before the guard, this file was overwritten silently.
        Path out = tmp.getRoot().toPath().resolve("X.java");
        String mine = "// my own controller, written by hand\npublic class X {}\n";
        Files.writeString(out, mine);

        assertEquals(GeneratedFileWriter.Outcome.REFUSED,
            GeneratedFileWriter.write(out, GENERATED_BODY));
        assertEquals(mine, Files.readString(out));
    }

    @Test
    public void deletingTheMarkerIsHowYouTakeOwnership() throws Exception {
        // The documented gesture, exercised end to end: generate, strip the marker,
        // regenerate, and the file is now permanently yours.
        Path out = tmp.getRoot().toPath().resolve("X.java");
        GeneratedFileWriter.write(out, GENERATED_BODY);

        String owned = GENERATED_BODY.replace("GENERATED", "hand-owned") + "// mine now\n";
        Files.writeString(out, owned);

        assertEquals(GeneratedFileWriter.Outcome.REFUSED,
            GeneratedFileWriter.write(out, GENERATED_BODY));
        assertEquals(owned, Files.readString(out));
    }

    @Test
    public void theMarkerIsMatchedAnywhere_notOnlyInOnePhrasing() throws Exception {
        // Generators word their headers differently ("/** GENERATED — …",
        // "// GENERATED — DO NOT EDIT — …"). A guard tied to one exact phrasing would
        // fail OPEN on the others, which is the failure mode being removed.
        Path out = tmp.getRoot().toPath().resolve("X.kt");
        Files.writeString(out, "// GENERATED — DO NOT EDIT — output-format prompt\nval x = 1\n");

        assertEquals(GeneratedFileWriter.Outcome.WRITTEN,
            GeneratedFileWriter.write(out, "// GENERATED — DO NOT EDIT — v2\nval x = 2\n"));
    }

    @Test
    public void aHandWrittenFileMerelyMentioningTheWordIsNotOurs() throws Exception {
        // The guard's own fail-open: a bare substring match treated any file containing
        // the word as generator output and clobbered it — the silent overwrite this
        // class exists to prevent, produced by the class itself. These are the shapes
        // that actually occur in hand-written source.
        for (String mine : new String[] {
                "// NOT GENERATED - hand-maintained, see the ADR\npublic class X {}\n",
                "public enum Kind { GENERATED, MANUAL }\n",
                "/** Explains why the GENERATED files are disposable. */\npublic class X {}\n",
        }) {
            Path out = tmp.newFolder().toPath().resolve("X.java");
            Files.writeString(out, mine);
            assertEquals(mine, GeneratedFileWriter.Outcome.REFUSED,
                    GeneratedFileWriter.write(out, GENERATED_BODY));
            assertEquals(mine, Files.readString(out));
        }
    }

    @Test
    public void everyGeneratorsRealHeaderShapeIsStillRecognised() throws Exception {
        // The tolerance that matters: prose after the token varies per generator, so
        // narrowing the match must not start refusing our OWN output.
        for (String header : new String[] {
                "/** GENERATED - wire DTO for Council. */\npublic class X {}\n",
                " * GENERATED - runtime drift gate.\n",
                "// GENERATED - DO NOT EDIT - output-format prompt\n",
                "/** GENERATED (#234) - strict Jackson deserializers. */\n",
        }) {
            Path out = tmp.newFolder().toPath().resolve("X.java");
            Files.writeString(out, header);
            assertEquals(header, GeneratedFileWriter.Outcome.WRITTEN,
                    GeneratedFileWriter.write(out, GENERATED_BODY));
        }
    }

    @Test
    public void theRefusalNamesTheFileAndTheWayOut() {
        Path out = tmp.getRoot().toPath().resolve("X.java");
        String msg = GeneratedFileWriter.refusedMessage(out);

        assertTrue(msg.contains("X.java"));
        assertTrue(msg.contains("GENERATED"));
        // An unexplained refusal gets the file deleted by hand — the outcome refusing
        // exists to prevent — so the message must say how to get the generated version.
        assertTrue(msg.contains("delete"));
    }

    // === the output-path collision check ====================================

    @Test
    public void twoGeneratorsClaimingOnePathWithDifferentContentIsAnError() throws Exception {
        // The real case: `entity` and `value-object` both emit a Java type for an
        // object.value at the same path — a POJO class and a record. Whichever ran second
        // lost, silently, and the DTO tier ended up bound to whichever won.
        Path out = tmp.newFolder().toPath().resolve("Settings.java");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("JavaObjectCodeGenerator");
            GeneratedFileWriter.write(out, "/** GENERATED */\npublic class Settings {}\n");

            run.attributeTo("SpringValueObjectGenerator");
            try {
                GeneratedFileWriter.write(out, "/** GENERATED */\npublic record Settings() {}\n");
                fail("expected a collision to be raised, not resolved by generator order");
            } catch (GeneratorException expected) {
                String m = expected.getMessage();
                // Both names, or the reader cannot tell which pair to stop selecting.
                assertTrue(m, m.contains("JavaObjectCodeGenerator"));
                assertTrue(m, m.contains("SpringValueObjectGenerator"));
                assertTrue(m, m.contains("Settings.java"));
            }
        }
    }

    @Test
    public void byteIdenticalReEmissionIsNotACollision() throws Exception {
        // Matches the TypeScript rule: a shared artifact rendered once per entity is one
        // file. Only DIFFERING content makes the result depend on generator order.
        Path out = tmp.newFolder().toPath().resolve("Shared.java");
        String same = "/** GENERATED */\npublic final class Shared {}\n";
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("GeneratorA");
            GeneratedFileWriter.write(out, same);
            run.attributeTo("GeneratorB");
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(out, same));
        }
    }

    @Test
    public void aPathNobodyCanWriteIsNotACollision() throws Exception {
        // Refusing is a WARNING, never a build failure — this class says so twice. The
        // collision check used to claim the path BEFORE asking the marker question, so two
        // generators colliding on a path the adopter HAND-OWNS killed the reactor over an
        // ordering that could not affect the output: neither write would reach disk.
        Path out = tmp.newFolder().toPath().resolve("Settings.java");
        String mine = "// my own Settings, written by hand\npublic class Settings {}\n";
        Files.writeString(out, mine);

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("JavaObjectCodeGenerator");
            assertEquals(GeneratedFileWriter.Outcome.REFUSED,
                GeneratedFileWriter.write(out, "/** GENERATED */\npublic class Settings {}\n"));

            run.attributeTo("SpringValueObjectGenerator");
            assertEquals(GeneratedFileWriter.Outcome.REFUSED,
                GeneratedFileWriter.write(out, "/** GENERATED */\npublic record Settings() {}\n"));
        }
        assertEquals(mine, Files.readString(out));
    }

    @Test
    public void aRefusedPathDoesNotPoisonALaterRealCollision() throws Exception {
        // The other half: moving the claim after the refusal must not make a refused path
        // swallow a genuine conflict that follows it. Once the adopter takes the file back
        // (marker restored), the two differing emissions are order-dependent again.
        Path out = tmp.newFolder().toPath().resolve("Settings.java");
        Files.writeString(out, "// hand-owned\npublic class Settings {}\n");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("JavaObjectCodeGenerator");
            assertEquals(GeneratedFileWriter.Outcome.REFUSED,
                GeneratedFileWriter.write(out, "/** GENERATED */\npublic class Settings {}\n"));
        }

        Files.delete(out);
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("JavaObjectCodeGenerator");
            GeneratedFileWriter.write(out, "/** GENERATED */\npublic class Settings {}\n");
            run.attributeTo("SpringValueObjectGenerator");
            try {
                GeneratedFileWriter.write(out, "/** GENERATED */\npublic record Settings() {}\n");
                fail("expected the collision to be raised once both writes can reach disk");
            } catch (GeneratorException expected) {
                assertTrue(expected.getMessage(), expected.getMessage().contains("Settings.java"));
            }
        }
    }

    @Test
    public void withNoRunOpenTheCheckIsInert() throws Exception {
        // An embedder or a single-generator test never opens a run and must behave exactly
        // as before — last write wins, no exception.
        Path out = tmp.newFolder().toPath().resolve("Solo.java");
        GeneratedFileWriter.write(out, "/** GENERATED */\npublic class Solo { int a; }\n");
        assertEquals(GeneratedFileWriter.Outcome.WRITTEN,
            GeneratedFileWriter.write(out, "/** GENERATED */\npublic class Solo { int b; }\n"));
    }

    @Test
    public void closingARunEndsItsScope() throws Exception {
        Path out = tmp.newFolder().toPath().resolve("Scoped.java");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("GeneratorA");
            GeneratedFileWriter.write(out, "/** GENERATED */\nclass Scoped { int a; }\n");
        }
        assertNull("a closed run must not leak onto the next one", GeneratedFileWriter.currentRun());
        // The same path, different content, is now free again — a new build, not a collision.
        GeneratedFileWriter.write(out, "/** GENERATED */\nclass Scoped { int b; }\n");
    }

    // === manifest-aware writes ================================================

    @Test
    public void absentFile_writesAndRecords() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(out, GENERATED_BODY));
        }
        assertEquals(GENERATED_BODY, Files.readString(out));
        assertEquals(HashManifest.contentHash(GENERATED_BODY), HashManifest.recordedHash(genState, "gen/X.java"));
    }

    @Test
    public void manifestIsWrittenOncePerRun_onFlushNotOnEachWrite() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(project.resolve("gen/A.java"), GENERATED_BODY);
            GeneratedFileWriter.write(project.resolve("gen/B.java"), GENERATED_BODY);
            assertFalse(HashManifest.exists(genState));
            run.flush();
            assertEquals(HashManifest.contentHash(GENERATED_BODY), HashManifest.recordedHash(genState, "gen/A.java"));
            assertEquals(HashManifest.contentHash(GENERATED_BODY), HashManifest.recordedHash(genState, "gen/B.java"));
        }
    }

    @Test
    public void runThatChangesNothing_leavesTheManifestFileAlone() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");
        Files.createDirectories(out.getParent());
        Files.writeString(out, GENERATED_BODY);
        Files.createDirectories(genState.resolve(".hashes"));
        String manifest = "{\"gen/X.java\": \"" + HashManifest.contentHash(GENERATED_BODY) + "\"}";
        Files.writeString(genState.resolve(".hashes/.root.json"), manifest);

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.UNCHANGED, GeneratedFileWriter.write(out, GENERATED_BODY));
        }
        assertEquals("not rewritten (a rewrite would pretty-print it)", manifest,
                Files.readString(genState.resolve(".hashes/.root.json")));
    }

    @Test
    public void firstRunAdoption_markerFilePresentNoManifest_isAdoptedNotRefused() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");
        Files.createDirectories(out.getParent());
        Files.writeString(out, GENERATED_BODY); // pre-existing, never recorded

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(out, GENERATED_BODY));
            assertEquals(List.of(out.toString()), run.adoptedPaths());
        }
        assertEquals(HashManifest.contentHash(GENERATED_BODY), HashManifest.recordedHash(genState, "gen/X.java"));
    }

    @Test
    public void firstRunAdoption_noMarkerNoManifest_isRefusedNotAdopted() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");
        Files.createDirectories(out.getParent());
        String mine = "// hand-written, no marker\npublic class X {}\n";
        Files.writeString(out, mine);

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.REFUSED, GeneratedFileWriter.write(out, GENERATED_BODY));
            assertTrue(run.adoptedPaths().isEmpty());
        }
        assertEquals(mine, Files.readString(out));
        assertNull(HashManifest.recordedHash(genState, "gen/X.java"));
    }

    @Test
    public void pristineRecordedFile_isOverwrittenAndReRecorded() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
        }
        String fresh = "/** GENERATED — REST controller for Council. */\npublic class X { int y; }\n";
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(out, fresh));
        }
        assertEquals(fresh, Files.readString(out));
        assertEquals(HashManifest.contentHash(fresh), HashManifest.recordedHash(genState, "gen/X.java"));
    }

    @Test
    public void unchangedContent_isReaffirmedNotRewritten() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
        }
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.UNCHANGED, GeneratedFileWriter.write(out, GENERATED_BODY));
        }
    }

    @Test
    public void unchangedWriteStillClaimsThePath_soADifferingSecondEmitterCollides() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
        }
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            run.attributeTo("GeneratorA");
            assertEquals(GeneratedFileWriter.Outcome.UNCHANGED, GeneratedFileWriter.write(out, GENERATED_BODY));
            run.attributeTo("GeneratorB");
            try {
                GeneratedFileWriter.write(out, "/** GENERATED */\npublic class X { int other; }\n");
                fail("expected an output path collision");
            } catch (GeneratorException e) {
                assertTrue(e.getMessage(), e.getMessage().contains("Output path collision")
                    && e.getMessage().contains("GeneratorA") && e.getMessage().contains("GeneratorB"));
            }
        }
        assertEquals(GENERATED_BODY, Files.readString(out));
    }

    @Test
    public void editedRecordedFile_handEditsKeep_isRefusedByNameAndStaysRecorded() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
        }
        String edited = GENERATED_BODY + "// mine\n";
        Files.writeString(out, edited);

        String fresh = "/** GENERATED — REST controller for Council. */\npublic class X { int z; }\n";
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            run.attributeTo("SomeGenerator", GeneratedFileWriter.HAND_EDITS_KEEP, null);
            assertEquals(GeneratedFileWriter.Outcome.REFUSED, GeneratedFileWriter.write(out, fresh));
        }
        assertEquals(edited, Files.readString(out));
        // Still recorded under its ORIGINAL hash — the refusal must repeat next run.
        assertEquals(HashManifest.contentHash(GENERATED_BODY), HashManifest.recordedHash(genState, "gen/X.java"));
    }

    @Test
    public void editedRecordedFile_handEditsOverwrite_isReplacedAndReBaselined() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
        }
        Files.writeString(out, GENERATED_BODY + "// mine\n");

        String fresh = "/** GENERATED — REST controller for Council. */\npublic class X { int z; }\n";
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            run.attributeTo("SomeGenerator", GeneratedFileWriter.HAND_EDITS_OVERWRITE, null);
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(out, fresh));
            assertEquals(List.of(out.toString()), run.overwrittenHandEditedPaths());
        }
        assertEquals(fresh, Files.readString(out));
        assertEquals(HashManifest.contentHash(fresh), HashManifest.recordedHash(genState, "gen/X.java"));
    }

    @Test
    public void strangerFile_isNeverTouchedByOverwritePolicy() throws Exception {
        // A file never recorded as ours stays refused even when the generator's policy is
        // `overwrite` — `overwrite` only ever replaces what the manifest shows we wrote.
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");
        Files.createDirectories(out.getParent());
        String mine = "// never ours\npublic class X {}\n";
        Files.writeString(out, mine);

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            run.attributeTo("SomeGenerator", GeneratedFileWriter.HAND_EDITS_OVERWRITE, null);
            assertEquals(GeneratedFileWriter.Outcome.REFUSED, GeneratedFileWriter.write(out, GENERATED_BODY));
        }
        assertEquals(mine, Files.readString(out));
    }

    @Test
    public void untrackedPathOutsideProjectRoot_fallsBackToMarkerOnlyRule() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path outside = tmp.newFolder().toPath().resolve("X.java"); // sibling, not under project

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(outside, GENERATED_BODY));
            assertEquals(1, run.untrackedCount());
        }
        assertEquals(GENERATED_BODY, Files.readString(outside));
    }

    // ---- ADR-0064: identical bytes are never rewritten, and the manifest is written once ----

    private static final java.nio.file.attribute.FileTime LONG_AGO =
        java.nio.file.attribute.FileTime.fromMillis(1_000_000_000_000L);

    @Test
    public void identicalBytes_markerOnlyRule_keepTheTimestamp() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("X.java");
        Files.writeString(out, GENERATED_BODY);
        Files.setLastModifiedTime(out, LONG_AGO);

        GeneratedFileWriter.write(out, GENERATED_BODY);

        assertEquals(LONG_AGO, Files.getLastModifiedTime(out));
    }

    @Test
    public void identicalBytes_withManifest_keepTheTimestampWhetherRecordedOrNot() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");
        Files.createDirectories(out.getParent());
        Files.writeString(out, GENERATED_BODY);          // on disk, never recorded: the adopt path
        Files.setLastModifiedTime(out, LONG_AGO);

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
        }
        assertEquals("adopted, not rewritten", LONG_AGO, Files.getLastModifiedTime(out));

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.UNCHANGED, GeneratedFileWriter.write(out, GENERATED_BODY));
        }
        assertEquals("recorded and identical", LONG_AGO, Files.getLastModifiedTime(out));
    }

    @Test
    public void aRunThatChangesNothingLeavesTheManifestAlone() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("gen/X.java");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
        }
        Path manifest = genState.resolve(".hashes/.root.json");
        String before = Files.readString(manifest);
        Files.setLastModifiedTime(manifest, LONG_AGO);

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.write(out, GENERATED_BODY);
            run.flush();
        }
        assertEquals(before, Files.readString(manifest));
        assertEquals("not saved when nothing changed", LONG_AGO, Files.getLastModifiedTime(manifest));
    }

    @Test
    public void writeIfChanged_writesOnlyWhenTheBytesDiffer() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("deep/dir/f.txt");
        assertTrue(GeneratedFileWriter.writeIfChanged(out, "one"));
        Files.setLastModifiedTime(out, LONG_AGO);
        assertFalse(GeneratedFileWriter.writeIfChanged(out, "one"));
        assertEquals(LONG_AGO, Files.getLastModifiedTime(out));
        assertTrue(GeneratedFileWriter.writeIfChanged(out, "two"));
        assertEquals("two", Files.readString(out));
    }

    // === a stringified object never reaches a generated file ===========================

    @Test
    public void refusesOutputContainingAStringifiedObject_namingFileAndGenerator() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("gen/helper.ts");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("ts-helper");
            GeneratedFileWriter.write(out, "export const x = [object Object];\n");
            fail("expected ERR_GEN_STRINGIFIED_OBJECT");
        } catch (GeneratorException e) {
            assertTrue(e.getMessage(), e.getMessage().contains("ERR_GEN_STRINGIFIED_OBJECT"));
            assertTrue(e.getMessage(), e.getMessage().contains("helper.ts") && e.getMessage().contains("'ts-helper'"));
        }
        assertFalse(Files.exists(out));
    }

    @Test
    public void thePlainByteWriterIsNotACodegenPathAndWritesTheTextAsGiven() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("meta/meta.base.json");
        String metadata = "{ \"@description\": \"Fixes the [object Object] label bug\" }\n";
        assertTrue(GeneratedFileWriter.writeIfChanged(out, metadata));
        assertEquals(metadata, Files.readString(out));
    }

    @Test
    public void aCaptureRunFailsOnAStringifiedObjectToo() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("virtual/helper.ts");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginCaptureRun()) {
            GeneratedFileWriter.write(out, "[object Object]");
            fail("expected ERR_GEN_STRINGIFIED_OBJECT");
        } catch (GeneratorException e) {
            assertTrue(e.getMessage().contains("ERR_GEN_STRINGIFIED_OBJECT"));
        }
    }

    // === generated source that does not parse is refused (ERR_GEN_SYNTAX) ===============

    @Test
    public void refusesBrokenJava_namingFileGeneratorAndPosition_andWritesNothing() throws Exception {
        Path bad = tmp.getRoot().toPath().resolve("gen/Broken.java");
        Path good = tmp.getRoot().toPath().resolve("gen/Fine.java");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.attributeTo("spring-entity");
            GeneratedFileWriter.write(good, "// GENERATED\nclass Fine {}\n");
            assertEquals(GeneratedFileWriter.Outcome.REFUSED,
                GeneratedFileWriter.write(bad, "// GENERATED\nclass Broken {\n  void f() {\n}\n"));
            run.assertSyntaxClean();
            fail("expected ERR_GEN_SYNTAX");
        } catch (GeneratorException e) {
            String m = e.getMessage();
            assertTrue(m, m.contains("ERR_GEN_SYNTAX") && m.contains("Broken.java"));
            assertTrue(m, m.contains("'spring-entity'") && m.matches("(?s).*Broken\\.java \\(generator 'spring-entity'\\) \\d+:\\d+ .*"));
            assertFalse(m, m.contains("Fine.java"));
        }
        assertFalse(Files.exists(bad));
    }

    @Test
    public void brokenJavaWithNoRunIsRaisedAtOnce() throws Exception {
        Path bad = tmp.getRoot().toPath().resolve("gen/Broken.java");
        try {
            GeneratedFileWriter.write(bad, "// GENERATED\nclass Broken {\n");
            fail("expected ERR_GEN_SYNTAX");
        } catch (GeneratorException e) {
            assertTrue(e.getMessage(), e.getMessage().contains("ERR_GEN_SYNTAX"));
        }
        assertFalse(Files.exists(bad));
    }

    @Test
    public void aCaptureRunRefusesBrokenJavaToo() throws Exception {
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginCaptureRun()) {
            GeneratedFileWriter.write(tmp.getRoot().toPath().resolve("v/Broken.java"), "class Broken {");
            run.assertSyntaxClean();
            fail("expected ERR_GEN_SYNTAX");
        } catch (GeneratorException e) {
            assertTrue(e.getMessage().contains("ERR_GEN_SYNTAX"));
        }
    }

    @Test
    public void aCaptureRunNamesBrokenJavaByItsProjectPath_notTheCaptureDirectory() throws Exception {
        // verify renders into a directory outside the project that stands in for the real output
        // directory; the adopter can only act on the path in their project.
        Path project = tmp.newFolder("project").toPath();
        Path rendered = tmp.newFolder("verify-capture", "out-0").toPath();
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginCaptureRun()) {
            run.keyCapturesAs(project, java.util.Map.of(rendered, project.resolve("generated/java")));
            run.attributeTo("spring-entity");
            GeneratedFileWriter.write(rendered.resolve("shop/Broken.java"), "// GENERATED\nclass Broken {\n");
            run.assertSyntaxClean();
            fail("expected ERR_GEN_SYNTAX");
        } catch (GeneratorException e) {
            String m = e.getMessage();
            assertTrue(m, m.contains("generated/java/shop/Broken.java (generator 'spring-entity')"));
            assertFalse(m, m.contains("verify-capture"));
            assertFalse(m, m.contains("nothing was written"));
        }
    }

    @Test
    public void validJavaIsWritten() throws Exception {
        Path ok = tmp.getRoot().toPath().resolve("gen/Ok.java");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN,
                GeneratedFileWriter.write(ok, "// GENERATED\nrecord Ok(int a) {}\n"));
            run.assertSyntaxClean();
        }
        assertTrue(Files.exists(ok));
    }

    @Test
    public void theQuotedStringLiteralIsCodeOnPurposeAndIsWritten() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("gen/Q.java");
        String body = "/** GENERATED */\nclass Q { String t = \"[object Object]\"; }\n";
        assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(out, body));
    }

    @Test
    public void captureRun_holdsEveryWriteInMemoryAndWritesNothing() throws Exception {
        Path a = tmp.getRoot().toPath().resolve("virtual/out/A.java");
        Path b = tmp.getRoot().toPath().resolve("virtual/out/sub/b.txt");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginCaptureRun()) {
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(a, GENERATED_BODY));
            assertTrue(GeneratedFileWriter.writeIfChanged(b, "bytes"));
            assertEquals(2, run.captured().size());
            assertEquals(GENERATED_BODY, new String(run.captured().get(a.toAbsolutePath().normalize()),
                java.nio.charset.StandardCharsets.UTF_8));
            assertEquals("bytes", new String(run.captured().get(b.toAbsolutePath().normalize()),
                java.nio.charset.StandardCharsets.UTF_8));
        }
        assertFalse("a capture run writes no file", Files.exists(tmp.getRoot().toPath().resolve("virtual")));
        assertNull(GeneratedFileWriter.currentRun());
    }

    // === output that cannot carry the marker (template, docs, services files) =========

    private static final String PAGE = "# Customer\n\nA page with no marker.\n";

    @Test
    public void unmarked_noManifest_overwritesWhatIsThereInsteadOfRefusing() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("docs/customer.md");
        Files.createDirectories(out.getParent());
        Files.writeString(out, "old page\n");
        assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.writeUnmarked(out, PAGE));
        assertEquals(PAGE, Files.readString(out));
    }

    @Test
    public void unmarked_withManifest_isRecordedAndAnExistingUnrecordedFileIsAdopted() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("docs/customer.md");
        Files.createDirectories(out.getParent());
        Files.writeString(out, "a page from before the manifest\n");

        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.writeUnmarked(out, PAGE));
            assertEquals(List.of(out.toString()), run.adoptedPaths());
        }
        assertEquals(PAGE, Files.readString(out));
        assertEquals(HashManifest.contentHash(PAGE), HashManifest.recordedHash(genState, "docs/customer.md"));
    }

    @Test
    public void unmarked_withManifest_unchangedBytesAreNotRewritten() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("docs/customer.md");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.writeUnmarked(out, PAGE.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        Files.setLastModifiedTime(out, LONG_AGO);
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            assertEquals(GeneratedFileWriter.Outcome.UNCHANGED, GeneratedFileWriter.writeUnmarked(out, PAGE));
        }
        assertEquals(LONG_AGO, Files.getLastModifiedTime(out));
    }

    @Test
    public void unmarked_withManifest_aHandEditIsRefusedByNameUnderKeep() throws Exception {
        Path project = tmp.newFolder().toPath();
        Path genState = project.resolve(".metaobjects/.gen-state");
        Path out = project.resolve("docs/customer.md");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            GeneratedFileWriter.writeUnmarked(out, PAGE);
        }
        String edited = PAGE + "my own paragraph\n";
        Files.writeString(out, edited);
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.configureManifest(genState, project);
            run.attributeTo("api-docs", GeneratedFileWriter.HAND_EDITS_KEEP, null);
            assertEquals(GeneratedFileWriter.Outcome.REFUSED, GeneratedFileWriter.writeUnmarked(out, PAGE + "new\n"));
        }
        assertEquals(edited, Files.readString(out));
        assertEquals(HashManifest.contentHash(PAGE), HashManifest.recordedHash(genState, "docs/customer.md"));
    }

    @Test
    public void unmarked_captureRun_holdsTheBytesAndWritesNothing() throws Exception {
        Path out = tmp.getRoot().toPath().resolve("virtual/docs/customer.md");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginCaptureRun()) {
            GeneratedFileWriter.writeUnmarked(out, PAGE);
            assertEquals(PAGE, new String(run.captured().get(out.toAbsolutePath().normalize()),
                java.nio.charset.StandardCharsets.UTF_8));
        }
        assertFalse(Files.exists(tmp.getRoot().toPath().resolve("virtual")));
    }
}
