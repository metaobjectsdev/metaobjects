package com.metaobjects.testsupport;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

public class ProofTest {

    @Rule
    public final TemporaryFolder temp = new TemporaryFolder();

    @Test
    public void aPassingCaseLeavesExactlyOneLine() throws IOException {
        Path dir = temp.getRoot().toPath().resolve("proof");
        Proof.write(dir.toString(), "java", "render-conformance/loop");
        assertEquals(List.of("java\trender-conformance/loop"), Files.readAllLines(dir.resolve("java.tsv")));
    }

    @Test
    public void nothingIsWrittenWhenTheFolderIsUnset() {
        Path dir = temp.getRoot().toPath();
        Proof.write(null, "java", "render-conformance/loop");
        Proof.write("", "java", "render-conformance/loop");
        assertFalse(Files.exists(dir.resolve("java.tsv")));
    }

    @Test
    public void aFileNamesItsCaseByItsPathUnderFixtures() {
        assertEquals("api-contract-conformance/scenarios/list",
                Proof.caseOf("/repo/fixtures/api-contract-conformance/scenarios/list.yaml"));
    }
}
