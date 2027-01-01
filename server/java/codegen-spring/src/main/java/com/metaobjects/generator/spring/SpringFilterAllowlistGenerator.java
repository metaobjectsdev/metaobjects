package com.metaobjects.generator.spring;

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.spring when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringGeneratorSupport;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.SpringTypeMapper;
import com.metaobjects.generator.spring.TphPlan;

import static com.metaobjects.generator.spring.SpringNaming.firstRdbSource;

import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.GeneratorIOWriter;
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.object.MetaObject;
import com.metaobjects.source.MetaSource;
import com.metaobjects.source.RdbSource;

import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.generator.util.JavaIdentifiers;

/**
 * Generator: one {@code <Entity>FilterAllowlist.java} per writable
 * {@code object.entity} ({@code source.rdb @kind="table"}) that emits a
 * static allowlist (per the cross-port FR-009 spec). The allowlist contains
 * the set of filterable field names plus the operator-set permitted per
 * field (gated by field subtype).
 *
 * <p>Authoring contract: only fields with {@code @filterable: true} appear
 * in the allowlist. If no field is marked filterable the file is still
 * emitted (with empty constants) so the generated controller can
 * unconditionally delegate to it without conditional codegen branching.</p>
 *
 * <p>Operators-per-subtype mapping (FR-009 §5, identical across ports):</p>
 * <ul>
 *   <li>{@code string} / {@code enum} → {@code eq, ne, in, like, isNull}</li>
 *   <li>{@code uuid} → {@code eq, ne, in, isNull} (no {@code like} — not a substring type, no ordering)</li>
 *   <li>{@code int / long / short / byte / float / double / decimal /
 *       currency / date / timestamp / time} →
 *       {@code eq, ne, gt, gte, lt, lte, in, isNull}</li>
 *   <li>{@code boolean} → {@code eq, isNull}</li>
 * </ul>
 *
 * <p>{@link ObjectField} children are skipped — they have no SQL column
 * surface that filters can target.</p>
 *
 * <p>Args:</p>
 * <ul>
 *   <li>{@code outputDir} (required): output directory root.</li>
 * </ul>
 */
public class SpringFilterAllowlistGenerator extends MultiFileDirectGeneratorBase<MetaObject> {

    /** Metadata attribute marking a field as filterable in the generated allowlist. */
    static final String ATTR_FILTERABLE = "filterable";

    /** {@code Map.of} has overloads up to ten key/value pairs and no more. */
    private static final int MAP_OF_MAX_PAIRS = 10;

    @Override
    protected Class<MetaObject> getFilterClass() {
        return MetaObject.class;
    }

    @Override
    public void execute(MetaDataLoader loader) {
        parseArgs();
        Path outRoot = Paths.get(outDir.getAbsolutePath());
        for (MetaObject declared : loader.getMetaObjects()) {
            if (!isSelected(declared)) continue;
            // FR-044: a served report is emitted from its read model, whose derived fields
            // all carry @filterable (Table C), so there is no report branch below. Any
            // other report has no shape and emits nothing.
            MetaObject entity = RestSurfaceGate.restShapeOf(declared);
            if (entity == null) continue;
            if (TphPlan.isTphSubtype(entity)) continue; // folded into the base — no own allowlist
            if (!appliesTo(entity)) continue;
            emit(entity, outRoot, loader);
        }
    }

    /**
     * True iff this generator emits a filter allowlist for {@code entity} — the same
     * shared {@link RestSurfaceGate#emitsRestSurface} decision the controller makes,
     * because the controller's list handler READS this allowlist by name. A read-only
     * view-kind {@code object.projection} (F22) has a list route, so it has an
     * allowlist; the filter grammar does not care that the source cannot be written.
     *
     * <p>Also a sourceless entity ({@link RestSurfaceGate#isSourcelessEntity}): no controller,
     * but an allowlist for the list endpoint its adopter writes over a store MetaObjects does
     * not manage.</p>
     */
    public static boolean appliesTo(MetaObject entity) {
        return RestSurfaceGate.emitsRestSurface(entity) || RestSurfaceGate.isSourcelessEntity(entity);
    }

    /**
     * Build the {@code (fieldName → opSet)} map for {@code entity}. Only
     * fields with {@code @filterable: true} are included; subtypes outside
     * the FR-009 vocabulary collapse to the empty op-set (defensive — the
     * allowlist becomes an effective "field is unknown" gate).
     */
    static Map<String, Set<String>> computeFilterableOps(MetaObject entity) {
        return computeFilterableOps(entity, null);
    }

    static Map<String, Set<String>> computeFilterableOps(MetaObject entity, MetaDataLoader loader) {
        // #484: a served report's credential column is hidden from the response, so it must not be
        // filterable either: a filter on it would be an oracle for the secret.
        if (com.metaobjects.generator.util.GeneratorUtil.isReport(entity)) {
            List<String> credentials = SpringGeneratorSupport.credentialNames(entity);
            if (!credentials.isEmpty()) {
                List<MetaField> open = new java.util.ArrayList<>();
                for (MetaField f : entity.getMetaFields()) {
                    if (!credentials.contains(f.getName())) open.add(f);
                }
                return computeFilterableOps(open, List.of(), Set.of());
            }
        }
        return computeFilterableOps(
            entity.getMetaFields(),
            SpringGeneratorSupport.credentialNames(entity),
            RestSurfaceGate.requestKeyFieldNames(entity, loader));
    }

    /**
     * {@link #computeFilterableOps(MetaObject)} over an explicit field list — used for a TPH base,
     * whose allowlist is the UNION of the base's own + every subtype-only filterable column (so the
     * polymorphic + per-subtype lists can filter on subtype columns, matching the Python/TS lanes).
     */
    static Map<String, Set<String>> computeFilterableOps(Iterable<MetaField> fields) {
        return computeFilterableOps(fields, SpringGeneratorSupport.credentialNames(toList(fields)), Set.of());
    }

    /**
     * {@link #computeFilterableOps(Iterable)} with the credential names given: a TPH base passes the
     * names any declaration in its hierarchy marks, since a shared column is declared once per subtype
     * and the union keeps only the first declaration. Such a column is a credential whichever
     * declaration comes first.
     */
    static Map<String, Set<String>> computeFilterableOps(Iterable<MetaField> fields, java.util.Collection<String> credentials) {
        return computeFilterableOps(fields, credentials, Set.of());
    }

    static Map<String, Set<String>> computeFilterableOps(
            Iterable<MetaField> fields,
            java.util.Collection<String> credentials,
            Set<String> requestKeys) {
        Map<String, Set<String>> out = new LinkedHashMap<>();
        for (MetaField field : fields) {
            if (field instanceof ObjectField || field instanceof com.metaobjects.field.MapField) continue;
            // A credential (view.password / @secret) is never filterable, whatever @filterable says:
            // a filter on it is an oracle for the secret. Left off the allowlist, a request for it
            // is refused as any unknown field is.
            if (credentials.contains(field.getName())) continue;
            boolean declared = isFilterable(field);
            boolean requestKey = !declared && !field.isArrayType() && requestKeys.contains(field.getName());
            if (!declared && !requestKey) continue;
            Set<String> ops = opsForField(field);
            if (requestKey) ops = RestSurfaceGate.requestKeyOps(ops);
            if (ops.isEmpty()) continue;
            out.putIfAbsent(SpringNaming.fieldNamesOf(field).json(), ops); // dedup base/subtype column names
        }
        return out;
    }

    private static java.util.List<MetaField> toList(Iterable<MetaField> fields) {
        java.util.List<MetaField> out = new java.util.ArrayList<>();
        fields.forEach(out::add);
        return out;
    }

    /** The filterable fields of one route of a TPH hierarchy: the shared union, with that route's request keys. */
    private static Map<String, Set<String>> computeRouteFilterableOps(
            MetaObject base, MetaObject route, MetaDataLoader loader) {
        java.util.List<MetaField> union = new java.util.ArrayList<>();
        base.getMetaFields().forEach(union::add);
        union.addAll(TphPlan.collectSubtypeFields(base, loader));
        Set<String> unclear = RestSurfaceGate.unclearWords(base, loader).keySet();
        union.removeIf(f -> unclear.contains(SpringNaming.fieldNamesOf(f).json()));
        return computeFilterableOps(union, SpringGeneratorSupport.hierarchyCredentialNames(base),
            RestSurfaceGate.requestKeyFieldNames(route, loader));
    }

    /** True iff {@code field} carries {@code @filterable: true} as a metadata attribute. */
    protected static boolean isFilterable(MetaField field) {
        if (!field.hasMetaAttr(ATTR_FILTERABLE)) return false;
        Object raw = field.getMetaAttr(ATTR_FILTERABLE).getValue();
        if (raw instanceof Boolean b) return b;
        return Boolean.parseBoolean(String.valueOf(raw));
    }

    /** True for a scalar (non-array) {@code field.decimal}: the DTO declares it {@code java.math.BigDecimal}. */
    private static boolean isDecimalTyped(MetaField<?> field) {
        return !field.isArrayType() && field instanceof com.metaobjects.field.DecimalField;
    }

    /** True for a scalar (non-array) {@code field.duration}: the DTO declares it {@code java.time.Duration}. */
    private static boolean isDurationTyped(MetaField<?> field) {
        return !field.isArrayType() && field instanceof com.metaobjects.field.DurationField;
    }

    private static Set<String> opsForField(MetaField field) {
        // Single source of truth — com.metaobjects.query.FilterOps (the same
        // band the loader's validation path reads). Returns a canonical-ordered
        // set so the emitted source is stable; an unbanded subtype → empty set,
        // which computeFilterableOps drops.
        //
        // Field-level, not subtype-level: an int-backed field.enum (@intValueMap)
        // stores as an integer, so `like` is not in its band.
        return com.metaobjects.query.FilterOps.opsForField(field);
    }

    /** Default package of the helper runtime the output imports. */
    public static final String RUNTIME_PACKAGE = "com.metaobjects.generator.spring.runtime";

    /** Generator arg overriding {@link #RUNTIME_PACKAGE}. */
    public static final String ARG_RUNTIME_PACKAGE = "runtimePackage";

    protected void emit(MetaObject entity, Path outRoot, MetaDataLoader loader) {
        String[] split = SpringNaming.splitFqn(entity.getName());
        String pkg = split[0];
        String shortName = split[1];
        String className = SpringNaming.filterAllowlistName(shortName);

        // FR-017 TPH: a discriminator base's allowlist unions its subtype-only filterable columns
        // and keeps the discriminator, so `GET /<base>?filter[<disc>][in]=A,B` narrows the
        // polymorphic list (FR-017 "Filter allowlists"; TS, C# and Python admit it too). Decimal
        // columns are admitted like any other: since ADR-0019 Amendment 1 an operand parses
        // exactly (FilterParser, DECIMAL_FIELDS), so the old reason to exclude them is gone.
        //
        // The per-subtype routes admit the same @filterable fields, so /<base>/<seg> also accepts
        // the discriminator (AND'd with the route's own: a no-op or an empty list) and another
        // subtype's columns (an empty list). FR-017 gives each subtype its own allowlist that
        // rejects both; only TypeScript emits that. Answers stay truthful either way, so it is
        // left to an adopter who wants the 400 to own this generator: subclass it and name the
        // subclass in the Maven plugin's <generator><classname>. The unmarked request keys are
        // each route's own, so a subtype route that differs from the base gets its own rules.
        Map<String, Set<String>> opsByField = TphPlan.isTphBase(entity, loader)
            ? computeRouteFilterableOps(entity, entity, loader)
            : computeFilterableOps(entity, loader);

        // The decimal-typed fields among the filterable ones, by the type the DTO declares.
        java.util.List<String> decimalFields = new java.util.ArrayList<>();
        for (MetaField f : entity.getMetaFields()) {
            String jName = SpringNaming.fieldNamesOf(f).json();
            if (opsByField.containsKey(jName) && isDecimalTyped(f)) decimalFields.add(jName);
        }
        if (TphPlan.isTphBase(entity, loader)) {
            for (MetaField f : TphPlan.collectSubtypeFields(entity, loader)) {
                String jName = SpringNaming.fieldNamesOf(f).json();
                if (opsByField.containsKey(jName) && isDecimalTyped(f)
                        && !decimalFields.contains(jName)) decimalFields.add(jName);
            }
        }

        // The duration-typed filterable fields. Under wire.durations: iso an operand is a canonical
        // ISO-8601 span (the accepted form, compared as a span); under native it stays the raw string.
        java.util.List<String> durationFields = new java.util.ArrayList<>();
        if (loader.getRoot().getWireFormat().durationsIso()) {
            java.util.List<MetaField> durationCandidates = new java.util.ArrayList<>();
            entity.getMetaFields().forEach(durationCandidates::add);
            if (TphPlan.isTphBase(entity, loader)) durationCandidates.addAll(TphPlan.collectSubtypeFields(entity, loader));
            for (MetaField f : durationCandidates) {
                String jName = SpringNaming.fieldNamesOf(f).json();
                if (opsByField.containsKey(jName) && isDurationTyped(f)
                        && !durationFields.contains(jName)) durationFields.add(jName);
            }
        }

        // The list-query rules: the same fields and operators, in declaration order, plus how each
        // operand is read, the model's sortable fields and every non-credential field name.
        java.util.List<MetaField> allFields = new java.util.ArrayList<>();
        entity.getMetaFields().forEach(allFields::add);
        boolean tphBase = TphPlan.isTphBase(entity, loader);
        if (tphBase) allFields.addAll(TphPlan.collectSubtypeFields(entity, loader));
        Map<String, java.util.List<String>> unclear = RestSurfaceGate.unclearWords(entity, loader);
        allFields.removeIf(f -> unclear.containsKey(SpringNaming.fieldNamesOf(f).json()));
        java.util.Collection<String> credentials = tphBase
            ? SpringGeneratorSupport.hierarchyCredentialNames(entity)
            : SpringGeneratorSupport.credentialNames(entity);

        SpringJavaWriter w = new SpringJavaWriter();
        if (!pkg.isEmpty()) w.packageName(pkg);
        String runtime = getArg(ARG_RUNTIME_PACKAGE, RUNTIME_PACKAGE);
        w.use(runtime + ".ListQueryRules");
        boolean anyRule = allFields.stream().anyMatch(f -> !credentials.contains(f.getName()));
        if (anyRule) w.use(runtime + ".FieldRule");
        if (allFields.stream().anyMatch(f -> !credentials.contains(f.getName()) && formatOf(f) != null)) {
            w.use(runtime + ".FilterValueFormat");
        }
        w.use("java.util.Map");
        w.use("java.util.Set");
        w.line("/**");
        w.commentLine(" * GENERATED — per-entity FR-009 filter allowlist for " + shortName + ".");
        w.commentLine(" * FIELDS lists the filterable field names; OPS_BY_FIELD constrains the");
        w.commentLine(" * operator vocabulary for each field by its subtype.");
        w.commentLine(" */");
        try (var cls = w.block("public final class " + className + " {")) {
            // FIELDS — the field-name set. Use Set.of() for the empty + small cases.
            w.line("public static final Set<String> FIELDS = Set.of(" + quotedList(opsByField.keySet()) + ");");
            w.blank();
            writeOpsByField(w, opsByField);
            // DECIMAL_FIELDS — the filterable fields whose operand is a decimal. FilterParser parses
            // each such operand with the W2 grammar and compares it exactly (ADR-0019 Amendment 1);
            // a malformed one is 400 invalid_filter_value.
            w.blank();
            w.line("/** Filterable fields typed decimal: their operands parse exactly (W2), never through a double. */");
            w.line("public static final Set<String> DECIMAL_FIELDS = Set.of(" + quotedList(decimalFields) + ");");
            w.blank();
            w.line("/** Filterable fields typed duration under wire.durations: iso: their operands parse as a span. */");
            w.line("public static final Set<String> DURATION_FIELDS = Set.of(" + quotedList(durationFields) + ");");
            w.blank();
            boolean durationsIso = loader.getRoot().getWireFormat().durationsIso();
            writeListQueryRules(w, "RULES", entity, opsByField, allFields, credentials, durationsIso, unclear);
            TphPlan.Plan plan = tphBase ? TphPlan.planFor(entity, loader) : null;
            if (plan != null) {
                for (TphPlan.Subtype st : plan.subtypes()) {
                    String suffix = RestSurfaceGate.routeRulesSuffix(entity, st.entity(), st.value(), loader);
                    if (suffix.isEmpty()) continue;
                    w.blank();
                    if (RestSurfaceGate.hierarchyRenames(entity, loader)) {
                        // The words of this subtype alone, each the field it names there.
                        java.util.List<MetaField> own = new java.util.ArrayList<>();
                        st.entity().getMetaFields().forEach(own::add);
                        writeListQueryRules(w, "RULES" + suffix, st.entity(),
                            computeFilterableOps(own, credentials, RestSurfaceGate.requestKeyFieldNames(st.entity(), loader)),
                            own, credentials, durationsIso);
                        continue;
                    }
                    writeListQueryRules(w, "RULES" + suffix, entity,
                        computeRouteFilterableOps(entity, st.entity(), loader), allFields, credentials, durationsIso);
                }
            }
            // No instances — pure constants holder.
            w.blank();
            w.line("private " + className + "() {}");
        }

        try {
            Path outFile = outRoot.resolve(pkg.replace('.', '/')).resolve(className + ".java");
            GeneratedFileWriter.write(outFile, w.toString(), entity);
        } catch (IOException e) {
            throw new GeneratorException(
                "failed writing " + className + ".java for entity " + entity.getName() + ": " + e, e);
        }
    }

    /** {@code RULES}: what {@code ListQueryParser} reads a list route's query string against. */
    protected void writeListQueryRules(SpringJavaWriter w, String constant, MetaObject entity,
                                       Map<String, Set<String>> opsByField,
                                       java.util.List<MetaField> allFields, java.util.Collection<String> credentials,
                                       boolean durationsIso) {
        writeListQueryRules(w, constant, entity, opsByField, allFields, credentials, durationsIso, Map.of());
    }

    /** As above, with the words this route refuses because each subtype means another field by them. */
    protected void writeListQueryRules(SpringJavaWriter w, String constant, MetaObject entity,
                                       Map<String, Set<String>> opsByField,
                                       java.util.List<MetaField> allFields, java.util.Collection<String> credentials,
                                       boolean durationsIso, Map<String, java.util.List<String>> unclear) {
        w.line("/** What a list query may ask, in field declaration order (read by ListQueryParser). */");
        w.line("public static final ListQueryRules " + constant + " = ListQueryRules.builder()");
        w.deeper(1, () -> {
            opsByField.forEach((name, ops) ->
                w.line(".filter(\"" + JavaIdentifiers.escapeStringLiteral(name) + "\", " + fieldRule(named(allFields, name), ops, durationsIso) + ")"));
            for (MetaField f : entity.getMetaFields()) {
                if (!isDeclaredSortable(f) || credentials.contains(f.getName())) continue;
                if (unclear.containsKey(SpringNaming.fieldNamesOf(f).json())) continue;
                String order = f.hasMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER)
                    ? f.getMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER).getValueAsString() : null;
                String jLit = SpringNaming.fieldNamesOf(f).jsonLit();
                w.line("desc".equals(order)
                    ? ".sort(" + jLit + ", \"desc\")"
                    : ".sort(" + jLit + ")");
            }
            java.util.List<String> entityTextCases = RestSurfaceGate.declaredEntityTextSortCases(entity);
            if (!entityTextCases.isEmpty()) {
                java.util.Set<String> seenText = new java.util.LinkedHashSet<>();
                for (MetaField f : allFields) {
                    if (credentials.contains(f.getName()) || !seenText.add(f.getName())) continue;
                    if (!RestSurfaceGate.isTextSortField(f)) continue;
                    w.line(".textSortCases(" + SpringNaming.fieldNamesOf(f).jsonLit() + ", " + quotedList(entityTextCases) + ")");
                }
            }
            java.util.Set<String> names = new java.util.LinkedHashSet<>();
            for (MetaField f : allFields) {
                if (!credentials.contains(f.getName())) names.add(SpringNaming.fieldNamesOf(f).json());
            }
            for (String name : names) {
                MetaField f = named(allFields, name);
                String type = opsByField.containsKey(name) || f.isArrayType() || f instanceof ObjectField
                    || f instanceof com.metaobjects.field.MapField
                    || !com.metaobjects.query.FilterOps.supportsFiltering(f.getSubType())
                    ? null : fieldRule(f, Set.of(), durationsIso);
                // A marker value of a field with no type here is read as text.
                boolean typed = type != null
                    && (formatOf(f) != null || !type.startsWith("FieldRule.of(FieldRule.Kind.STRING)"));
                String esc = JavaIdentifiers.escapeStringLiteral(name);
                w.line(typed ? ".field(\"" + esc + "\", " + type + ")" : ".field(\"" + esc + "\")");
            }
            for (MetaField f : allFields) {
                SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(f);
                if (fn.json().equals(fn.model()) || credentials.contains(fn.model())) continue;
                w.line(".name(" + fn.jsonLit() + ", \"" + fn.model() + "\")");
            }
            unclear.forEach((word, values) -> w.line(".elsewhere("
                + quotedList(java.util.List.of(word,
                    RestSurfaceGate.unclearWordMessage(word, SpringNaming.controllerPath(entity), values))) + ")"));
            w.line(".build();");
        });
    }

    /** {@code @sortable} where declared, else {@code @filterable}; only a scalar with an order. */
    protected static boolean isDeclaredSortable(MetaField field) {
        if (field.isArrayType() || field instanceof ObjectField || field instanceof com.metaobjects.field.MapField) return false;
        if (!com.metaobjects.query.FilterOps.supportsFiltering(field.getSubType())) return false;
        if (field.hasMetaAttr(MetaField.ATTR_SORTABLE)) {
            return Boolean.parseBoolean(String.valueOf(field.getMetaAttr(MetaField.ATTR_SORTABLE).getValue()));
        }
        return isFilterable(field);
    }

    private static MetaField named(java.util.List<MetaField> fields, String name) {
        for (MetaField f : fields) {
            if (SpringNaming.fieldNamesOf(f).json().equals(name)) return f;
        }
        throw new IllegalStateException("no field " + name);
    }

    /** The {@code FilterValueFormat.Format} constant a scalar field's operand is checked against, or null. */
    private static String formatOf(MetaField<?> f) {
        if (f.isArrayType()) return null;
        if (f instanceof com.metaobjects.field.DateField) return "DATE";
        if (f instanceof com.metaobjects.field.TimeField) return "TIME";
        if (f instanceof com.metaobjects.field.TimestampField) return "TIMESTAMP";
        if (f instanceof com.metaobjects.field.UuidField) return "UUID";
        if (f instanceof com.metaobjects.field.DecimalField) return "DECIMAL";
        if (f instanceof com.metaobjects.field.DurationField) return "DURATION";
        return null;
    }

    /** The Java expression building one field's {@code FieldRule}. */
    private static String fieldRule(MetaField<?> f, Set<String> ops, boolean durationsIso) {
        String format = formatOf(f);
        boolean number = f instanceof com.metaobjects.field.IntegerField || f instanceof com.metaobjects.field.LongField
            || f instanceof com.metaobjects.field.DoubleField || f instanceof com.metaobjects.field.FloatField
            || f instanceof com.metaobjects.field.DecimalField || f instanceof com.metaobjects.field.CurrencyField;
        String kind = f instanceof com.metaobjects.field.BooleanField ? "BOOLEAN"
            : number ? "NUMBER"
            : "DATE".equals(format) || "TIME".equals(format) || "TIMESTAMP".equals(format) ? "DATETIME"
            : "STRING";
        StringBuilder rule = new StringBuilder("FieldRule.of(FieldRule.Kind.")
            .append(kind).append(ops.isEmpty() ? "" : ", " + quotedList(ops)).append(')');
        if (format != null) rule.append(".withFormat(FilterValueFormat.Format.").append(format).append(')');
        if ("TIMESTAMP".equals(format) && !SpringTypeMapper.localTimeOptIn(f)) rule.append(".asInstant()");
        if (!f.isArrayType() && (f instanceof com.metaobjects.field.IntegerField
                || f instanceof com.metaobjects.field.LongField || f instanceof com.metaobjects.field.CurrencyField)) {
            rule.append(".asInteger()");
        }
        if (!f.isArrayType() && f instanceof com.metaobjects.field.EnumField && f.hasMetaAttr("values")) {
            Object values = f.getMetaAttr("values").getValue();
            if (values instanceof java.util.List<?> members && !members.isEmpty()) {
                java.util.List<String> names = new java.util.ArrayList<>();
                for (Object member : members) names.add(String.valueOf(member));
                rule.append(".withEnumValues(").append(quotedList(names)).append(')');
            }
        }
        if (isDecimalTyped(f)) rule.append(".withOperand(FieldRule.Operand.DECIMAL)");
        if (durationsIso && isDurationTyped(f)) rule.append(".withOperand(FieldRule.Operand.DURATION)");
        return rule.toString();
    }

    /** {@code OPS_BY_FIELD}: each filterable field to its operator set. */
    protected void writeOpsByField(SpringJavaWriter w, Map<String, Set<String>> opsByField) {
        if (opsByField.isEmpty()) {
            w.line("public static final Map<String, Set<String>> OPS_BY_FIELD = Map.of();");
            return;
        }
        // Map.of stops at ten pairs; past that the same map is spelled with
        // Map.ofEntries. Ten or fewer keep the Map.of form, so every allowlist that
        // compiled before is byte-identical. (A served report makes EVERY derived field
        // filterable, FR-044 Table C, so a wide report crosses ten where a hand-marked
        // entity rarely did.)
        boolean entries = opsByField.size() > MAP_OF_MAX_PAIRS;
        w.line("public static final Map<String, Set<String>> OPS_BY_FIELD = " + (entries ? "Map.ofEntries(" : "Map.of("));
        w.deeper(1, () -> {
            int i = 0;
            for (Map.Entry<String, Set<String>> e : opsByField.entrySet()) {
                String pair = "\"" + JavaIdentifiers.escapeStringLiteral(e.getKey()) + "\", Set.of(" + quotedList(e.getValue()) + ")";
                w.line((entries ? "Map.entry(" + pair + ")" : pair) + (i++ < opsByField.size() - 1 ? "," : ""));
            }
        });
        w.line(");");
    }

    /** {@code "a", "b", "c"}: each name as a Java string literal, comma separated. */
    protected static String quotedList(java.util.Collection<String> names) {
        List<String> out = new java.util.ArrayList<>();
        for (String n : names) out.add("\"" + JavaIdentifiers.escapeStringLiteral(n) + "\"");
        return String.join(", ", out);
    }

    // === MultiFileDirectGeneratorBase abstract-method stubs ====================
    @Override
    protected void writeSingleFile(MetaObject md, GeneratorIOWriter<?> writer) { /* unused */ }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getSingleWriter(
            MetaDataLoader loader, MetaObject md, PrintWriter pw) {
        return null;
    }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getFinalWriter(
            MetaDataLoader loader, OutputStream out) {
        return null;
    }

    @Override
    protected void writeFinalFile(Collection<MetaObject> metadata, GeneratorIOWriter<?> writer) { /* none */ }

    @Override
    protected String getSingleOutputFilePath(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[0].replace('.', '/');
    }

    @Override
    protected String getSingleOutputFilename(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[1] + "FilterAllowlist.java";
    }
}
