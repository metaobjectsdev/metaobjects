package com.metaobjects.integration.api;

import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;

import javax.tools.JavaCompiler;
import javax.tools.ToolProvider;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/** Load, generate and compile, shared by the two list-query runners. */
final class ListQuerySources {
    private ListQuerySources() {}

    static MetaDataLoader load(Path metaJson, String name) {
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, name);
        loader.setSourceURIs(List.of(URIHelper.toURI(
            "model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))));
        loader.init();
        return loader;
    }

    static void generate(MultiFileDirectGeneratorBase<?> generator, MetaDataLoader loader, Path outDir,
                         Map<String, String> extraArgs) {
        Map<String, String> args = new HashMap<>(extraArgs);
        args.put("outputDir", outDir.toString());
        generator.setArgs(args);
        generator.execute(loader);
    }

    static void compile(Path srcDir, Path classesDir) throws IOException {
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        List<String> args = new ArrayList<>(List.of(
            "-d", classesDir.toString(), "-classpath", System.getProperty("java.class.path"), "-parameters"));
        try (Stream<Path> files = Files.walk(srcDir)) {
            files.filter(p -> p.toString().endsWith(".java")).forEach(p -> args.add(p.toString()));
        }
        if (javac.run(null, null, null, args.toArray(new String[0])) != 0) {
            throw new IllegalStateException("generated sources do not compile; see the javac output");
        }
    }
}
