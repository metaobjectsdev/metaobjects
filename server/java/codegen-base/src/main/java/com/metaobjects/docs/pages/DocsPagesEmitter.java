package com.metaobjects.docs.pages;

import com.google.gson.JsonObject;
import com.metaobjects.config.DependencySet;
import com.metaobjects.docs.metamodel.MetamodelDocsEmitter;
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.render.Escapers;
import com.metaobjects.render.Provider;
import com.metaobjects.render.RenderRequest;
import com.metaobjects.render.Renderer;

import java.nio.file.Path;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Renders the pages built over the docs view ({@link DocsViewPages}) through the shared Mustache
 * templates: {@code requirements.toon}, {@code agent/requirements.md} and the model-only
 * {@code agent/schema.md}. The one place the {@code requirements} and {@code agent-docs} generators
 * of Java and Kotlin meet, so each is a thin shell naming its arguments.
 *
 * <p>A template ref {@code agent/schema.md} resolves to {@code <templateDir>/agent/schema.md.mustache}
 * when a project supplies a template directory, else to the classpath resource
 * {@code metaobjects/templates/agent/schema.md.mustache}. A page the model has nothing for is not
 * in the result: no requirement, no requirement page; no table and no view, no schema page.</p>
 */
public final class DocsPagesEmitter {

    public static final String TOON_PATH = "requirements.toon";
    /** The directory the agent pages land in when the generator names none. */
    public static final String DEFAULT_AGENT_DIR = "agent";
    public static final String AGENT_REQUIREMENTS_PAGE = "requirements.md";
    public static final String AGENT_SCHEMA_PAGE = "schema.md";

    private DocsPagesEmitter() {
    }

    private static Provider provider(Path templateDir) {
        Provider base = MetamodelDocsEmitter.provider(templateDir, DocsPagesEmitter.class.getClassLoader());
        return ref -> {
            String body = base.resolve(ref);
            return body == null ? null : keepLineBreakAfterInlineSectionTag(body);
        };
    }

    private static final Pattern INLINE_SECTION_TAG_AT_LINE_END =
        Pattern.compile("(?m)^([^\\n]*\\S[^\\n]*?)(\\{\\{[#^/][^}\\n]*\\}\\})\\n");

    /**
     * The Mustache spec strips the line break after a section tag only when the tag stands alone on
     * its line. The JVM engine (mustache.java) strips it after a section tag at the end of ANY line,
     * so a template line such as {@code rows:{{#rows}}} loses its break and the rows run together. A
     * section tag that ends a line holding other text gets its break written twice, which the engine
     * then reads as the one the spec keeps. A line holding nothing else is left as written, and so
     * is a closing tag whose section opened on the same line, whose break the engine keeps.
     */
    static String keepLineBreakAfterInlineSectionTag(String template) {
        Matcher m = INLINE_SECTION_TAG_AT_LINE_END.matcher(template);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            // The text before the tag counts only when it is more than other tags.
            String before = m.group(1).replaceAll("\\{\\{[^}]*\\}\\}\\}?", "");
            // A closing tag whose section opened on the same line keeps its break in the engine
            // already ({@code use.{{#physical}} …{{/physical}}}): doubling it would add a blank line.
            String tag = m.group(2);
            boolean closesSameLine = tag.startsWith("{{/")
                && (m.group(1).contains("{{#" + tag.substring(3)) || m.group(1).contains("{{^" + tag.substring(3)));
            // The match ends with the line break, so repeating its last character doubles it.
            String breakAfter = m.group().substring(m.group().length() - 1);
            String replacement = before.isBlank() || closesSameLine ? m.group() : m.group() + breakAfter;
            m.appendReplacement(out, Matcher.quoteReplacement(replacement));
        }
        m.appendTail(out);
        return out.toString();
    }

    private static String render(String ref, Map<String, Object> data, Provider provider) {
        return new Renderer().render(new RenderRequest(null, ref, data, provider, Escapers.FORMAT_MARKDOWN, null, null));
    }

    /**
     * The requirements this project's ledger counts: its own, and a dependency's only when
     * {@code requirements.inherit} names that dependency's package ({@link DependencySet#inLedger}).
     * Null for a project with no dependency: every requirement in the view is its own.
     */
    public static Predicate<String> inLedger(MetaDataLoader loader) {
        DependencySet deps = loader.getRoot().getDependencySet();
        return deps.isEmpty() ? null : deps::inLedger;
    }

    /**
     * The objects that are this project's own to document in its schema: not a dependency's object
     * outside {@code scope.include}, and not a reference node ({@link GeneratorUtil#isImported}).
     * Null when nothing is imported: every object in the view is the project's own.
     */
    public static Predicate<String> inScope(MetaDataLoader loader) {
        List<MetaObject> objects = loader.getMetaObjects();
        Set<String> own = new HashSet<>();
        for (MetaObject o : GeneratorUtil.ownMetaObjects(loader)) own.add(o.getName());
        return own.size() == objects.size() ? null : own::contains;
    }

    /** {@code requirements.toon}, or nothing for an empty ledger. Keyed by path relative to {@code subDir}. */
    public static Map<String, String> requirementsPages(JsonObject view, String subDir, Path templateDir,
                                                        Predicate<String> inLedger) {
        Map<String, String> out = new LinkedHashMap<>();
        List<Map<String, Object>> rows = DocsViewPages.requirementRows(view, inLedger);
        if (rows.isEmpty()) return out;
        out.put(prefix(subDir) + TOON_PATH,
            render(DocsViewPages.REQUIREMENTS_TOON_REF, DocsViewPages.requirementsToonData(rows), provider(templateDir)));
        return out;
    }

    /**
     * {@code requirements.md} and the model-only {@code schema.md}, each only when the model has one, under
     * {@code dir} ({@link #DEFAULT_AGENT_DIR} for the standard {@code agent/} pages; empty writes them at the root).
     * {@code inLedger} filters the requirements ({@link #inLedger}); {@code inScope} the schema's objects ({@link #inScope}).
     */
    public static Map<String, String> agentPages(JsonObject view, boolean hasMigrate, String dir, Path templateDir,
                                                 Predicate<String> inLedger, Predicate<String> inScope) {
        Map<String, String> out = new LinkedHashMap<>();
        Provider provider = provider(templateDir);
        String prefix = prefix(dir);
        Map<String, Object> requirements = DocsViewPages.agentRequirementsPageData(view, inLedger,
            ledger -> render(DocsViewPages.REQUIREMENTS_LEDGER_REF, ledger, provider));
        if (requirements != null) {
            out.put(prefix + AGENT_REQUIREMENTS_PAGE, render(DocsViewPages.AGENT_REQUIREMENTS_REF, requirements, provider));
        }
        Map<String, Object> schema = DocsViewPages.agentSchemaPageData(view, hasMigrate, inScope);
        if (schema != null) {
            out.put(prefix + AGENT_SCHEMA_PAGE,
                DocsViewPages.keepOneTrailingNewline(render(DocsViewPages.AGENT_SCHEMA_REF, schema, provider)));
        }
        return out;
    }

    private static String prefix(String subDir) {
        return subDir == null || subDir.isEmpty() ? "" : subDir.replaceAll("/+$", "") + "/";
    }
}
