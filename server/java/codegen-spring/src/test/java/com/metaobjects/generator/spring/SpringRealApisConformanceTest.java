package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.loader.FileSource;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.ToolProvider;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Java lane of {@code fixtures/real-apis-conformance}: loads the seven published
 * vendor API models, generates (ValueObject, Dto, Names, RulesNames, Service, ServiceRoutes),
 * compiles with {@code javac},
 * and verifies that adding {@code calls-with-path-key.json} refuses exactly those calls
 * by name with {@code ERR_BINDING_PATH_MISMATCH}.
 */
public class SpringRealApisConformanceTest extends SharedRegistryTestBase {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Path CORPUS =
        SpringTestFixtures.findCorpusRoot().getParent().resolve("real-apis-conformance");
    private static final List<String> APIS =
        List.of("gmail", "calendar", "resend", "openai", "slack", "github", "stripe");

    private static final Pattern ADDR_PATTERN = Pattern.compile("; \"([^\"]+)\" addresses no row by key");
    private static final Pattern ON_PATTERN = Pattern.compile("on \"([^\"]+)\"");

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static List<String> loadKnownFaults(String api) throws IOException {
        JsonNode root = MAPPER.readTree(Files.readString(CORPUS.resolve("known-faults.json")));
        List<String> out = new ArrayList<>();
        for (JsonNode f : root.get("faults")) {
            if ("java".equals(f.get("language").asText()) && api.equals(f.get("api").asText())) {
                out.add(f.get("error").asText());
            }
        }
        Collections.sort(out);
        return out;
    }

    private static List<String> keyedOperations(String api) throws IOException {
        JsonNode doc = MAPPER.readTree(Files.readString(CORPUS.resolve(api).resolve("calls-with-path-key.json")));
        List<String> out = new ArrayList<>();
        for (JsonNode child : doc.get("metadata.root").get("children")) {
            Iterator<Map.Entry<String, JsonNode>> it = child.fields();
            while (it.hasNext()) {
                Map.Entry<String, JsonNode> e = it.next();
                if (!e.getKey().startsWith("api.")) continue;
                String apiName = e.getValue().path("name").asText("");
                for (JsonNode call : e.getValue().path("children")) {
                    Iterator<Map.Entry<String, JsonNode>> cit = call.fields();
                    while (cit.hasNext()) {
                        Map.Entry<String, JsonNode> ce = cit.next();
                        if (ce.getKey().startsWith("operation.")) {
                            out.add(apiName + "." + ce.getValue().path("name").asText(""));
                        }
                    }
                }
            }
        }
        Collections.sort(out);
        return out;
    }

    private static String namedOperation(String message) {
        Matcher m = ADDR_PATTERN.matcher(message);
        if (m.find()) return m.group(1);
        m = ON_PATTERN.matcher(message);
        return m.find() ? m.group(1) : "";
    }

    private static List<String> compileErrors(Path srcDir, Path classesDir) throws IOException {
        List<File> sources;
        try (Stream<Path> walk = Files.walk(srcDir)) {
            sources = walk.filter(f -> f.toString().endsWith(".java"))
                .sorted()
                .map(Path::toFile)
                .collect(Collectors.toList());
        }
        assertFalse("expected generated .java files under " + srcDir, sources.isEmpty());

        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        assertNotNull("JDK (not JRE) required — getSystemJavaCompiler() returned null", javac);
        DiagnosticCollector<JavaFileObject> diags = new DiagnosticCollector<>();
        List<String> errors = new ArrayList<>();
        try (StandardJavaFileManager fm = javac.getStandardFileManager(diags, null, null)) {
            List<String> opts = List.of(
                "-classpath", System.getProperty("java.class.path"),
                "-d", classesDir.toString());
            javac.getTask(null, fm, diags, opts, null, fm.getJavaFileObjectsFromFiles(sources)).call();
        }
        for (Diagnostic<? extends JavaFileObject> d : diags.getDiagnostics()) {
            if (d.getKind() != Diagnostic.Kind.ERROR) continue;
            String file = d.getSource() != null
                ? Path.of(d.getSource().getName()).getFileName().toString()
                : "<unknown>";
            errors.add(file + ": " + d.getMessage(null).replace(srcDir.toString(), "<out>"));
        }
        return errors;
    }

    @Test
    public void vendorModelsLoadGenerateAndCompile() throws Exception {
        for (String api : APIS) {
            Path modelFile = CORPUS.resolve(api).resolve("meta.vendor.json");
            MetaDataLoader loader = MetaDataLoader.fromUris("real-apis-" + api, List.of(modelFile.toUri()));
            assertTrue(api + ": expected zero load errors, got: " + loader.getErrors(), loader.getErrors().isEmpty());

            Path srcDir = tempFolder.newFolder("src-" + api).toPath();
            Path classesDir = tempFolder.newFolder("classes-" + api).toPath();

            List<String> found = new ArrayList<>();
            try {
                SpringValueObjectGenerator voGen = new SpringValueObjectGenerator();
                voGen.setArgs(Map.of("outputDir", srcDir.toString()));
                voGen.execute(loader);

                SpringDtoGenerator dtoGen = new SpringDtoGenerator();
                dtoGen.setArgs(Map.of("outputDir", srcDir.toString()));
                dtoGen.execute(loader);

                SpringNamesGenerator namesGen = new SpringNamesGenerator();
                namesGen.setArgs(Map.of("outputDir", srcDir.toString()));
                namesGen.execute(loader);

                SpringRulesNamesGenerator rulesNamesGen = new SpringRulesNamesGenerator();
                rulesNamesGen.setArgs(Map.of("outputDir", srcDir.toString()));
                rulesNamesGen.execute(loader);

                SpringServiceGenerator serviceGen = new SpringServiceGenerator();
                serviceGen.setArgs(Map.of("outputDir", srcDir.toString()));
                serviceGen.execute(loader);

                SpringServiceRoutesGenerator routesGen = new SpringServiceRoutesGenerator();
                routesGen.setArgs(Map.of("outputDir", srcDir.toString()));
                routesGen.execute(loader);
            } catch (Exception ex) {
                found.add(ex.getClass().getSimpleName() + ": " + ex.getMessage());
            }

            if (found.isEmpty()) {
                found.addAll(compileErrors(srcDir, classesDir));
            }
            Collections.sort(found);
            List<String> expected = loadKnownFaults(api);
            assertEquals(api + ": compile diagnostics mismatch", expected, found);
        }
    }

    @Test
    public void callsWithPathKeyAreRefusedByName() throws Exception {
        for (String api : APIS) {
            Path vendorFile = CORPUS.resolve(api).resolve("meta.vendor.json");
            Path keyedFile = CORPUS.resolve(api).resolve("calls-with-path-key.json");
            MetaDataLoader loader = new MetaDataLoader("real-apis-keyed-" + api);
            MetaDataException thrown = null;
            try {
                loader.load(List.of(new FileSource(vendorFile), new FileSource(keyedFile)));
            } catch (MetaDataException ex) {
                thrown = ex;
            }

            List<MetaDataException> errs = new ArrayList<>(loader.getErrors());
            if (thrown != null) errs.add(thrown);

            List<String> want = keyedOperations(api);
            List<ErrorCode> actualCodes = errs.stream()
                .map(e -> e.getCode().orElse(null))
                .collect(Collectors.toList());
            List<ErrorCode> wantCodes = Collections.nCopies(want.size(), ErrorCode.ERR_BINDING_PATH_MISMATCH);
            assertEquals(api + ": error codes", wantCodes, actualCodes);

            List<String> actualOps = errs.stream()
                .map(e -> namedOperation(e.getMessage()))
                .sorted()
                .collect(Collectors.toList());
            assertEquals(api + ": refused operations", want, actualOps);
        }
    }
}
