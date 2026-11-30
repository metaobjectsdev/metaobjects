package com.metaobjects.generator.util;

import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataLoaderTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * The stringified-object refusal allows the marker when the loaded model's own string values carry
 * it: an {@code @description} naming the symptom is prose, not an object turned into text.
 */
public class StringifiedObjectModelTextTest extends MetaDataLoaderTestBase {

    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private static final String PROSE = "Fixes the [object Object] label bug";

    private MetaDataLoader load(String description) throws Exception {
        Path model = tmp.getRoot().toPath().resolve("meta.widget.json");
        Files.writeString(model, "{ \"metadata.root\": { \"package\": \"acme\", \"children\": [\n"
            + "  { \"object.value\": { \"name\": \"Widget\", \"@description\": \"" + description + "\", \"children\": [\n"
            + "    { \"field.string\": { \"name\": \"label\" } } ] } } ] } }\n");
        return initLoader(List.of(model.toUri()));
    }

    @Test
    public void textAModelStringCarriesIsWritten() throws Exception {
        MetaDataLoader loader = load(PROSE);
        Path out = tmp.getRoot().toPath().resolve("gen/Widget.md");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.readModelText(loader.getRoot()).attributeTo("docs");
            assertEquals(GeneratedFileWriter.Outcome.WRITTEN, GeneratedFileWriter.write(out, "Widget: " + PROSE + "\n"));
        }
        assertTrue(Files.readString(out).contains(PROSE));
    }

    @Test
    public void aStringifiedObjectIsStillRefusedWhenNoModelStringCarriesIt() throws Exception {
        MetaDataLoader loader = load("Fixes the label bug");
        Path out = tmp.getRoot().toPath().resolve("gen/helper.ts");
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            run.readModelText(loader.getRoot()).attributeTo("ts-helper");
            GeneratedFileWriter.write(out, "export const x = [object Object];\n");
            fail("expected ERR_GEN_STRINGIFIED_OBJECT");
        } catch (GeneratorException e) {
            assertTrue(e.getMessage(), e.getMessage().contains("which no string in the model carries"));
            assertTrue(e.getMessage(), e.getMessage().contains("'ts-helper'"));
        }
        assertFalse(Files.exists(out));
    }
}
