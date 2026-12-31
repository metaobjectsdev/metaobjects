package com.metaobjects.generator.util;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.MetaData;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.lang.annotation.Annotation;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * What the Java tools say to a user who asks for a feature that Java, or Kotlin, does not have
 * (ADR-0078). Every text is in {@code metaobjects/port-gaps/<language>.json}, which is written from
 * the capability list. The Maven plugin serves both languages, so each has its own texts.
 */
public final class PortGaps {

    public static final PortGaps JAVA = new PortGaps("java");
    public static final PortGaps KOTLIN = new PortGaps("kotlin");

    /** The public page of language differences; {@code #<row id>} is one feature of it. */
    public static final String PAGE =
            "https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/language-differences.md";

    private final JsonObject texts;

    private PortGaps(String language) {
        String resource = "/metaobjects/port-gaps/" + language + ".json";
        try (InputStream in = PortGaps.class.getResourceAsStream(resource)) {
            if (in == null) throw new IllegalStateException("missing " + resource);
            texts = JsonParser.parseReader(new InputStreamReader(in, StandardCharsets.UTF_8)).getAsJsonObject();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** The texts of the language a generator is written in, an adopter's own copy included. */
    public static PortGaps of(Class<?> generator) {
        for (Annotation a : generator.getAnnotations()) {
            if (a.annotationType().getName().equals("kotlin.Metadata")) return KOTLIN;
        }
        return JAVA;
    }

    /** The message about a generator only another language ships, else {@code null}. */
    public String generator(String name) {
        return text("generators", name);
    }

    /** The message about a command only another language's tool has, else {@code null}. */
    public String command(String name) {
        return text("commands", name);
    }

    /** The error for a setting under which {@code generator} must not run. */
    String stop(String setting, String generator) {
        return text("stops", setting) + " Stopped: " + generator + ".";
    }

    private String text(String part, String name) {
        JsonElement found = texts.getAsJsonObject(part).get(name);
        return found == null ? null : found.getAsString();
    }

    /** One warning for each setting of the project that asks for something this language does not
     *  do, by the setting's name. */
    public Map<String, String> settingWarnings(Path projectRoot) {
        Map<String, String> warnings = new LinkedHashMap<>();
        Path file = projectRoot.resolve(".metaobjects").resolve("config.json");
        if (!Files.isRegularFile(file)) return warnings;
        JsonElement config;
        try {
            config = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        for (Map.Entry<String, JsonElement> setting : texts.getAsJsonObject("settings").entrySet()) {
            if (isSet(config, setting.getKey().split("\\."))) {
                warnings.put(setting.getKey(), setting.getValue().getAsString());
            }
        }
        return warnings;
    }

    private static boolean isSet(JsonElement at, String[] keys) {
        for (String key : keys) {
            if (at == null || !at.isJsonObject()) return false;
            at = at.getAsJsonObject().get(key);
        }
        if (at == null || at.isJsonNull()) return false;
        if (at.isJsonArray()) return !at.getAsJsonArray().isEmpty();
        if (at.isJsonObject()) return !at.getAsJsonObject().isEmpty();
        return !List.of("", "off", "false").contains(at.getAsString());
    }

    /** One warning for each feature the project's own model asks for and this language does not have. */
    public List<String> wordWarnings(MetaDataLoader loader) {
        List<MetaObject> objects = GeneratorUtil.ownMetaObjects(loader);
        List<String> warnings = new ArrayList<>();
        for (JsonElement word : texts.getAsJsonArray("words")) {
            JsonArray matches = word.getAsJsonObject().getAsJsonArray("match");
            List<String> users = new ArrayList<>();
            for (MetaObject object : objects) {
                if (uses(object, matches)) users.add(object.getShortName());
            }
            if (users.isEmpty()) continue;
            String more = users.size() > 1 ? " and " + (users.size() - 1) + " more" : "";
            warnings.add(word.getAsJsonObject().get("message").getAsString()
                    .replace("{object}", users.get(0) + more));
        }
        return warnings;
    }

    private static boolean uses(MetaObject object, JsonArray matches) {
        for (MetaData child : object.getChildren()) {
            for (JsonElement match : matches) {
                if (fits(child, match.getAsJsonObject())) return true;
            }
        }
        return false;
    }

    private static boolean fits(MetaData node, JsonObject match) {
        return node.getType().equals(match.get("type").getAsString())
                && (!match.has("subType") || node.getSubType().equals(match.get("subType").getAsString()))
                && (!match.has("attr") || (match.has("value")
                        ? match.get("value").getAsString().equals(valueOf(node, match.get("attr")))
                        : valueOf(node, match.get("attr")) != null))
                && (!match.has("without") || valueOf(node, match.get("without")) == null);
    }

    private static String valueOf(MetaData node, JsonElement attribute) {
        String name = attribute.getAsString();
        return node.hasMetaAttr(name) ? node.getMetaAttr(name).getValueAsString() : null;
    }
}
