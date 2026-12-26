package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.Generator;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import com.metaobjects.registry.ObjectClassRegistry;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import org.junit.After;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;

/**
 * A generated list route beside an export generator that covers only some objects, and over a
 * repository written before {@code list(ListQuery)}: what each cannot serve is a {@code 400}
 * before a row is read.
 */
public class GeneratedListRefusalCompileRunTest extends SharedRegistryTestBase {

    private static final ObjectMapper PLAIN = new ObjectMapper();

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @After
    public void resetRegistry() {
        ObjectClassRegistry.resetGlobal();
    }

    private static final String META = """
        { "metadata.root": { "package": "acme::thing", "children": [
          { "object.entity": { "name": "Thing", "children": [
            { "source.rdb": { "@table": "things" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "title", "@required": true, "@sortable": true } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
          ] } },
          { "object.entity": { "name": "Other", "children": [
            { "source.rdb": { "@table": "others" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
          ] } }
        ] } }
        """;

    private final List<String> reads = new ArrayList<>();
    private URLClassLoader cl;

    private void generate() throws Exception {
        Path work = tmp.newFolder("work").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(work, "refusal", META);
        Path gen = tmp.newFolder("gen").toPath();
        SpringReportExportGenerator export = new SpringReportExportGenerator();
        export.setFilters(List.of("acme::thing::Thing"));
        SpringControllerGenerator controllers = new SpringControllerGenerator();
        List<Generator> run = List.of(controllers, export, new SpringDtoGenerator(),
            new SpringRepositoryGenerator(), new SpringFilterAllowlistGenerator());
        for (Generator g : run) g.setArgs(Map.of("outputDir", gen.toString()));
        controllers.setRun(run);
        for (Generator g : run) g.execute(loader);
        Path classes = tmp.newFolder("classes").toPath();
        SpringTestFixtures.compileGenerated(gen, classes);
        cl = new URLClassLoader(new URL[] { classes.toUri().toURL() }, getClass().getClassLoader());
    }

    /** A repository that implements only the calls of the older interface. */
    private Object controller(String name) throws Exception {
        Class<?> repoType = cl.loadClass("acme.thing." + name + "Repository");
        InvocationHandler older = (proxy, method, args) -> {
            if (method.isDefault()) return InvocationHandler.invokeDefault(proxy, method, args);
            reads.add(method.getName());
            return method.getName().equals("count") ? (Object) 0L : List.of();
        };
        Object repo = Proxy.newProxyInstance(cl, new Class<?>[] { repoType }, older);
        Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
        return cl.loadClass("acme.thing." + name + "Controller")
            .getConstructor(repoType, ObjectMapper.class, Validator.class).newInstance(repo, PLAIN, validator);
    }

    /** The status of one list request, followed by the body of a refusal. */
    private String list(Object controller, String query) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/things");
        request.setQueryString(query);
        Map<String, String> params = new java.util.HashMap<>();
        for (String pair : query.split("&")) {
            if (pair.isEmpty()) continue;
            String[] kv = pair.split("=", 2);
            params.put(kv[0], kv[1]);
            request.addParameter(kv[0], kv[1]);
        }
        Method handler = null;
        for (Method m : controller.getClass().getMethods()) {
            if (m.getName().equals("list")) handler = m;
        }
        Object[] args = new Object[handler.getParameterCount()];
        for (int i = 0; i < args.length; i++) {
            var parameter = handler.getParameters()[i];
            if (parameter.getType() == jakarta.servlet.http.HttpServletRequest.class) {
                args[i] = request;
                continue;
            }
            var bound = parameter.getAnnotation(org.springframework.web.bind.annotation.RequestParam.class);
            String raw = params.get(bound.name());
            args[i] = raw == null || parameter.getType() == String.class ? raw : Integer.valueOf(raw);
        }
        ResponseEntity<?> answer;
        try {
            answer = (ResponseEntity<?>) handler.invoke(controller, args);
        } catch (java.lang.reflect.InvocationTargetException refused) {
            Throwable cause = refused.getCause();
            Method onRefusal = controller.getClass().getMethod("onUnsupportedQuery", cause.getClass());
            answer = (ResponseEntity<?>) onRefusal.invoke(controller, cause);
        }
        int status = answer.getStatusCode().value();
        return status + (status == 400 ? " " + PLAIN.writeValueAsString(answer.getBody()) : "");
    }

    @Test
    public void anOlderRepositoryRefusesWhatItsCallCannotSayBeforeReading() throws Exception {
        generate();
        Object things = controller("Thing");

        assertEquals("400 {\"error\":\"invalid_sort\",\"field\":\"title\"}", list(things, "sort=title:asc,id:desc"));
        assertEquals(true, list(things, "withNext=1").startsWith(
            "400 {\"error\":\"pagination.marker_unsupported\",\"param\":\"withNext\""));
        assertEquals(List.of(), reads);

        assertEquals("200", list(things, "sort=title:desc&limit=5"));
        assertEquals(List.of("list"), reads);
    }

    @Test
    public void aMarkerValueOfTheWrongTypeIsRefused() throws Exception {
        generate();
        String marker = Base64.getUrlEncoder().withoutPadding().encodeToString(
            "{\"s\":[[\"id\",\"asc\"]],\"v\":[\"seven\"]}".getBytes(StandardCharsets.UTF_8));
        String answer = list(controller("Thing"), "after=" + marker);
        assertEquals(answer, true, answer.startsWith(
            "400 {\"error\":\"pagination.invalid_value\",\"param\":\"after\",\"value\":\"" + marker + "\""));
        assertEquals(List.of(), reads);
    }

    @Test
    public void aListTheExportGeneratorDoesNotCoverCompilesAndRefusesCsv() throws Exception {
        generate();
        Object others = controller("Other");
        assertEquals("400 {\"error\":\"invalid_format\",\"expected\":[\"json\"]}", list(others, "format=csv"));
        assertEquals(List.of(), reads);
        assertEquals("200", list(others, "format=json"));
    }
}
