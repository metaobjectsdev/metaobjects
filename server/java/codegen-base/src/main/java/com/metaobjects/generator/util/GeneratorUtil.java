package com.metaobjects.generator.util;

import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.config.Scope;
import com.metaobjects.generator.MetaDataFilters;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

public class GeneratorUtil {

    /**
     * The sentence every Java and Kotlin generator writes into a generated file's "do not edit"
     * note. It is here, on the engine surface, because an ejected generator writes it too. See
     * {@link EditNote} before changing it.
     */
    public static final String EDIT_NOTE = "Change the model and run " + EditNote.GEN_COMMAND
        + ". A hand edit here is not merged, and " + EditNote.VERIFY_COMMAND + " fails on it.";

    public static Collection<MetaData> getFilteredMetaData(MetaDataLoader loader, MetaDataFilters filters ) {
        List<MetaData> own = new ArrayList<>();
        for (MetaData md : loader.getChildren()) {
            if (!isImported(md)) own.add(md);
        }
        return filterMetaData( own, MetaData.class, filters );
    }

    /**
     * FR-023 — true for an object a metadata DEPENDENCY owns: its package is one the project's
     * dependency snapshot exports and {@code scope.include} does not name. Such an object stays in
     * the loaded model (the project's own nodes {@code extends} and reference it), but it is
     * another project's to generate: a generator emits nothing for it, exactly as the TypeScript
     * and Python selection points do. False for anything that is not an object, and for every tree
     * loaded without dependencies.
     *
     * <p>Also true for a REFERENCE node: one declared only by sources the project marks
     * {@code "reference": true}. It loads and resolves, but another run generates it.</p>
     */
    public static boolean isImported(MetaData md) {
        if (!(md instanceof MetaObject)) return false;
        MetaDataLoader loader = md.getLoader();
        if (loader == null) return false;
        // A reference node (declared only by `reference` sources) is another run's to generate.
        if (loader.getRoot().getReferenceNodes().contains(md.getName())) return true;
        com.metaobjects.config.DependencySet deps = loader.getRoot().getDependencySet();
        return !deps.isEmpty() && !deps.inScope(md.getName());
    }

    /** {@code loader.getMetaObjects()} without the objects a dependency owns ({@link #isImported}). */
    public static List<MetaObject> ownMetaObjects(MetaDataLoader loader) {
        List<MetaObject> out = new ArrayList<>();
        for (MetaObject mo : loader.getMetaObjects()) {
            if (!isImported(mo)) out.add(mo);
        }
        return out;
    }

    /**
     * FR-023 — concrete {@code object.value} shapes owned by a dependency that an own generated
     * object (or template) reaches through {@code @objectRef} / {@code @parameterRef} /
     * {@code @payloadRef} / {@code @responseRef}, transitively through nested value objects.
     *
     * <p>If {@code scope.exclude} rules out any reached dependency value object, throws
     * {@link com.metaobjects.generator.GeneratorException} naming the referencing field, the
     * value object and {@code scope.exclude} so generation stops before writing broken code.</p>
     */
    public static List<MetaObject> reachedImportedValueObjects(MetaDataLoader loader) {
        com.metaobjects.config.DependencySet deps = loader.getRoot().getDependencySet();
        if (deps.isEmpty()) return List.of();
        java.util.Set<String> refNodes = loader.getRoot().getReferenceNodes();
        List<MetaObject> own = ownMetaObjects(loader);
        java.util.Set<String> ownKeys = new java.util.HashSet<>();
        for (MetaObject o : own) ownKeys.add(o.getName());

        java.util.Set<String> visited = new java.util.HashSet<>(ownKeys);
        java.util.Deque<MetaObject> queue = new java.util.ArrayDeque<>(own);
        java.util.LinkedHashMap<String, MetaObject> reached = new java.util.LinkedHashMap<>();

        java.util.function.BiConsumer<String, MetaObject> reach = (via, target) -> {
            if (target == null) return;
            if (!MetaObject.SUBTYPE_VALUE.equals(target.getSubType())) return;
            if (target.getChildren(com.metaobjects.source.MetaSource.class, true).stream()
                    .anyMatch(com.metaobjects.source.MetaSource::isRdb)) return;
            String fqn = target.getName();
            if (refNodes.contains(fqn)) return;
            if (deps.imported(fqn) && deps.excludes(fqn)) {
                throw new com.metaobjects.generator.GeneratorException(
                        "field \"" + via + "\" reaches value object \"" + fqn + "\", which is ruled out by "
                        + "scope.exclude — remove \"" + fqn + "\" from scope.exclude in .metaobjects/config.json "
                        + "so the generated code can compile.");
            }
            if (!ownKeys.contains(fqn) && deps.imported(fqn) && !isAbstract(target)) {
                reached.putIfAbsent(fqn, target);
                if (visited.add(fqn)) queue.add(target);
            } else if (visited.add(fqn) && !isImported(target)) {
                queue.add(target);
            }
        };

        for (MetaData child : loader.getRoot().getChildren()) {
            if (!"template".equals(child.getType())) continue;
            if (!deps.inScope(child.getName()) || refNodes.contains(child.getName())) continue;
            for (String attr : new String[] { "payloadRef", "responseRef" }) {
                MetaObject target = com.metaobjects.loader.References.refTarget(child, attr);
                reach.accept(child.getName() + "." + attr, target);
            }
        }

        while (!queue.isEmpty()) {
            MetaObject curr = queue.poll();
            for (com.metaobjects.field.MetaField<?> field : curr.getMetaFields()) {
                if (!field.hasMetaAttr(MetaObject.ATTR_OBJECT_REF)) continue;
                MetaObject target = com.metaobjects.util.MetaDataUtil.getObjectRef(field);
                reach.accept(curr.getName() + "." + field.getShortName(), target);
            }
            for (com.metaobjects.source.MetaSource src : curr.getChildren(com.metaobjects.source.MetaSource.class, true)) {
                MetaObject target = com.metaobjects.loader.References.refTarget(src, "parameterRef");
                if (target != null) reach.accept(curr.getName() + "." + src.getShortName(), target);
            }
        }

        List<MetaObject> out = new ArrayList<>(reached.values());
        out.sort(java.util.Comparator.comparing(MetaObject::getName));
        return out;
    }

    public static <T extends MetaData> Collection<T> getFilteredMetaData(MetaDataLoader loader, Class<T> clazz, MetaDataFilters filters ) {
        // FR-044: no generator that selects its objects here emits for an object.report, with
        // or without a view source. Dropped here because every direct per-object generator
        // (the Java model tier, the Mustache and PlantUML generators) selects its objects
        // through this overload.
        List<T> generatable = new ArrayList<>();
        for (T md : loader.getMetaData( clazz )) {
            if (!isReport(md) && !isImported(md)) generatable.add(md);
        }
        return filterMetaData( generatable, clazz, filters );
    }

    /**
     * True for an {@code object.report} (FR-044): the declared node or its read model.
     * The model-tier generators that ask this skip a report outright; a report that
     * declares a read-only {@code source.rdb @kind: view} would otherwise pass every
     * source-keyed gate. The REST-surface generators do not ask this to decide: they map
     * each object through {@link RestSurfaceGate#restShapeOf}, which serves a view-backed
     * report from its read model and drops every other report (Plan 3). The Kotlin Exposed
     * table generator emits the read-only table object of a view-backed report.
     */
    public static boolean isReport(MetaData md) {
        return md instanceof MetaObject && MetaObject.SUBTYPE_REPORT.equals(md.getSubType());
    }

    /**
     * True when {@code md} passes {@code filtersIn}: no inclusive filter, or one that matches,
     * and no {@code !}-exclusion that matches. The per-object test {@link #getFilteredMetaData}
     * applies to a whole collection.
     */
    public static boolean passesFilters( MetaData md, MetaDataFilters filtersIn ) {
        List<String> filters = filtersIn == null ? null : filtersIn.getFilters();
        if ( filters == null || filters.isEmpty() ) return true;

        boolean included = filters.stream().allMatch( f -> f.startsWith("!") );
        for (String f : filters) {
            if ( !f.startsWith("!") && filterMatch(md, f) ) {
                included = true;
                break;
            }
        }
        for (String f : filters) {
            if ( f.startsWith("!") && filterMatch(md, f.substring(1)) ) return false;
        }
        return included;
    }

    private static <T extends MetaData> Collection<T> filterMetaData( Collection<T> in, Class<T> clazz, MetaDataFilters filtersIn ) {
        List<T> out = new ArrayList<>();
        for (T md : in) {
            if ( passesFilters(md, filtersIn) ) out.add(md);
        }
        return out;
    }

    public static boolean filterMatch(MetaData md, String filter ) {

        String f = filter;
        int i = filter.indexOf( ".[");
        if ( i > 0 ) f = filter.substring( 0, i );

        boolean match = filterByName(md.getName(), f);

        if ( match && i > 0 ) match = filterByMetaData( md, filter.substring( i+1 ).trim());

        return match;
    }

    public static boolean filterByMetaData(MetaData md, String metaDataFilter) {
        if (metaDataFilter == null || metaDataFilter.trim().isEmpty()) {
            return false;
        }

        try {
            String [] v1 = metaDataFilter.split( "=");
            if ( v1.length > 0 ) {

                String[] attrs = v1[0].split(":");
                if ( attrs.length == 2 && attrs[0].equals("[attr")) {

                    String attrName = attrs[1];
                    if (attrName.length() < 2 || !attrName.endsWith("]")) {
                        return false; // Malformed attribute syntax
                    }
                    
                    String an = attrName.substring( 0, attrName.length()-1);
                    if ( md.hasMetaAttr( an ) ) {
                        if (v1.length > 1) {
                            String[] vals = v1[1].split("\"");
                            if ( vals.length > 0 ) {
                                return vals[0].equals( md.getMetaAttr(an).getValueAsString() );
                            }
                        }
                        else {
                            return true;
                        }
                    }
                }
            }
        } catch (Exception e) {
            // Return false for any malformed filter syntax
            return false;
        }

        return false;
    }

    /**
     * Whether {@code metaDataName} matches the {@code <filters>} name glob. The grammar is
     * {@link Scope#compilePattern}'s, the one every port's {@code scope} uses: {@code *} inside a
     * segment never crosses {@code ::}, a segment that is exactly {@code **} spans one or more
     * segments, and every other character (including {@code ?}, {@code @} and regex
     * metacharacters) is literal.
     *
     * <p>Before 8.2.0 {@code *} crossed {@code ::}, {@code @} matched one segment and {@code ?} one
     * character. A pattern the old rule matched but this one does not would silently drop objects
     * from the output, so it fails instead: the error names the pattern and its {@code **}
     * replacement.
     *
     * @throws MetaDataException when the legacy rule matches this name and the current one does not
     */
    public static boolean filterByName( String metaDataName, String nameFilter) {
        boolean matches = Scope.compilePattern(nameFilter).matcher( metaDataName ).matches();
        if (!matches && Pattern.compile(createLegacyRegexFromGlob(nameFilter)).matcher( metaDataName ).matches()) {
            throw new MetaDataException( vanishingFilterMessage( metaDataName, nameFilter ));
        }
        return matches;
    }

    private static String vanishingFilterMessage( String metaDataName, String nameFilter ) {
        StringBuilder msg = new StringBuilder("The <filters> pattern \"").append(nameFilter)
            .append("\" no longer selects \"").append(metaDataName)
            .append("\": since 8.2.0 a filter uses the scope grammar, where '*' stops at '::', '**' spans")
            .append(" packages, and '@' and '?' are ordinary characters. Without this error the object would")
            .append(" silently drop out of the generated output.");
        String suggestion = suggestReplacement( metaDataName, nameFilter );
        if (suggestion != null) {
            msg.append(" Replace it with \"").append(suggestion).append("\".");
        } else {
            msg.append(" Rewrite it with '*' (within a package) and '**' (across packages).");
        }
        return msg.toString();
    }

    /** The legacy pattern rewritten in the current grammar, or null when no rewrite selects {@code name}. */
    private static String suggestReplacement( String name, String glob ) {
        List<String> out = new ArrayList<>();
        for (String raw : glob.split( Pattern.quote(MetaData.PKG_SEPARATOR), -1 )) {
            boolean wild = raw.contains("*");
            boolean bare = wild && raw.chars().allMatch( c -> c == '*' );
            String segment = raw.replace('@', '*'); // the old one-segment wildcard is this grammar's '*'
            if (wild && bare) {
                if (out.isEmpty() || !out.get(out.size()-1).equals("**")) out.add("**");
            } else if (wild) {
                if (out.isEmpty() || !out.get(out.size()-1).equals("**")) out.add("**");
                out.add(segment);
            } else {
                out.add(segment);
            }
        }
        String candidate = String.join( MetaData.PKG_SEPARATOR, out );
        try {
            return Scope.compilePattern(candidate).matcher(name).matches() ? candidate : null;
        } catch (MetaDataException e) {
            return null;
        }
    }

    /**
     * The pre-8.2.0 {@code <filters>} glob, kept only to detect a filter whose selection shrank:
     * {@code *} any run (crossing {@code ::}), {@code @} one segment, {@code ?} one character,
     * every other character quoted.
     */
    private static String createLegacyRegexFromGlob(String glob)
    {
        StringBuilder out = new StringBuilder("^");
        StringBuilder literal = new StringBuilder();
        for(int i = 0; i < glob.length(); ++i)
        {
            final char c = glob.charAt(i);
            String wildcard = switch(c) {
                case '*' -> ".*";
                case '@' -> "[^:]+";
                case '?' -> ".";
                default -> null;
            };
            if (wildcard == null) { literal.append(c); continue; }
            if (literal.length() > 0) { out.append(Pattern.quote(literal.toString())); literal.setLength(0); }
            out.append(wildcard);
        }
        if (literal.length() > 0) out.append(Pattern.quote(literal.toString()));
        return out.append('$').toString();
    }

    public static String toRelativePackage( String p1, String p2 ) {

        if (p1.isEmpty() && p2.isEmpty() ) {
            return "";
        }

        if ( p2.isEmpty() ) return "";
        if ( p1.isEmpty() ) return p2 + "::";

        String [] p1s = p1.split("::");
        String [] p2s = p2.split("::");

        if ( !p1s[0].equals(p2s[0])) return p2 + "::";

        int max = p1s.length;
        if ( p2s.length < p1s.length ) max = p2s.length;

        int n = 0;
        while( max > n && p1s[n].equals(p2s[n])) {
            n++;
        }

        StringBuilder out = new StringBuilder();

        if ( p2s.length < p1s.length ) {
            out.append("...::");
        }
        else if (n==max) {
            out.append("::");
        }
        else {
            for (int i = n; i < max; i++) {
                out.append("..::");
            }
        }

        for (int i = n; i < p2s.length; i++ ) {
            out.append( p2s[i] +"::");
        }

        //out.append( "::");

        return out.toString();
    }

    public static String toCamelCase( String text, boolean capitalizeFirstChar ) {

        if (text == null || text.isEmpty()) {
            return text;
        }

        StringBuilder converted = new StringBuilder();

        boolean first = true;
        boolean convertNext = false;
        for (char ch : text.toCharArray()) {
            if (ch == '-') {
                convertNext = true;
            }
            else if (convertNext) {
                ch = Character.toTitleCase(ch);
                convertNext = false;
                converted.append(ch);
            }
            else if (first && capitalizeFirstChar) {
                ch = Character.toTitleCase(ch);
                converted.append(ch);
            }
            else {
                converted.append(ch);
            }
            if ( first ) first = false;
        }

        return converted.toString();
    }

    public static List<String> getUniquePackages(Collection<? extends MetaData> filtered ) throws IOException {
        List<String> pkgs = new ArrayList<>();

        filtered.forEach( md -> {
            if ( md instanceof MetaObject
                    && !pkgs.contains( md.getPackage() )) {
                pkgs.add( md.getPackage() );
            }
        });

        return pkgs;
    }

    public static boolean isAbstract( MetaData md ) {
        // Own-only read (do not walk the super-chain): matches the canonical
        // abstract contract in ValidationPhase + CanonicalJsonSerializer, so a
        // concrete entity extending an abstract base is NOT reported abstract.
        if ( md.hasMetaAttr(MetaData.ATTR_IS_ABSTRACT, false)
                && Boolean.TRUE.equals( md.getMetaAttr( MetaData.ATTR_IS_ABSTRACT, false ).getValue())) {
            return true;
        }
        return false;
    }

    /**
     * True when a string {@code @default} is one of the listed database expressions the database
     * fills in ({@code now()}, {@code current_timestamp}, {@code gen_random_uuid()}), not a value
     * the generated code may write. The list is
     * {@link com.metaobjects.database.DatabaseDefault#SPELLINGS}, the same in every port. For a
     * field, ask {@link com.metaobjects.database.DatabaseDefault#expression}, which also reads
     * {@code @dbDefault}.
     */
    public static boolean isSqlExpressionDefault(String text) {
        return com.metaobjects.database.DatabaseDefault.spelling(text) != null;
    }
}
