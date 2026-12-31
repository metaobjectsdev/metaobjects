package com.metaobjects.generator.spring;

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.spring when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringGeneratorSupport;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.TphPlan;

import com.metaobjects.field.DecimalField;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.InetField;
import com.metaobjects.field.DurationField;
import com.metaobjects.field.MapField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.field.StringField;
import com.metaobjects.reporting.ReportReadModel;
import com.metaobjects.field.UriField;
import com.metaobjects.layout.DataGridLayout;
import com.metaobjects.generator.EmitsReportExport;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.GeneratorIOWriter;
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.generator.util.JavaIdentifiers;
import com.metaobjects.generator.util.TenancyRefusal;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.util.Collection;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Generator {@code report-export}: the export modules behind a served report's
 * {@code ?format=csv|json|xml} (the "Report export" section of
 * {@code docs/features/api-contract.md}). Standalone: it is a catalog generator, never implied
 * by a library, and a project that does not wire it gets no export module and no {@code format}
 * branch in any route.
 *
 * <p>Emits, for a project:</p>
 * <ul>
 *   <li>ONE shared {@code ReportExportWriter} (in {@code writerPackage}): CSV quoting, CRLF, the
 *       {@code EXPORT_CSV_BOM} constant, the formula-injection guard (string-valued cells only),
 *       XML escaping and the root/row writing over JDK StAX. No third-party XML dependency.</li>
 *   <li>per served report {@code <R>}, one {@code <R>Export} beside its controller: the column
 *       list in derived-field order, the wire-form conversion of each cell, the cap
 *       ({@code MAX_ROWS}) and {@code csv(rows)} / {@code xml(rows)} calling the shared writer.</li>
 * </ul>
 *
 * <p>Being in the run is what turns the {@code format} branch on: the {@code routes} generator
 * sees this generator through {@link EmitsReportExport} and its handler reads
 * {@code <R>Export.MAX_ROWS}, so the cap is set once, here. A decimal cell is written as the
 * project's {@code wire.decimals} setting spells it, the same as the list route and the JSON
 * export.</p>
 *
 * <p>Args:</p>
 * <ul>
 *   <li>{@code outputDir} (required): output directory root.</li>
 *   <li>{@code maxRows} (default 100000): the most rows one export answers; one more is
 *       {@code 400 export_too_large}, nothing is truncated.</li>
 *   <li>{@code xmlNulls} ({@code empty} | {@code nil}; default {@code empty}): a null field is an
 *       empty element ({@code <f/>}, what Jackson's XML mapper writes for a null and so this
 *       port's standard), or an empty element with {@code xsi:nil="true"} and
 *       {@code xmlns:xsi} declared on the root.</li>
 *   <li>{@code csvBom} (default false): write a UTF-8 byte order mark first, emitted as the
 *       constant {@code EXPORT_CSV_BOM}.</li>
 *   <li>{@code writerPackage} (default: the package prefix the served reports share, else
 *       {@code export}): where the shared writer is written.</li>
 * </ul>
 *
 * <p>Registered as the cross-port stable name {@code report-export}
 * ({@code fixtures/generator-registry-conformance/registry.json}).</p>
 */
public class SpringReportExportGenerator extends MultiFileDirectGeneratorBase<MetaObject>
        implements EmitsReportExport {

    /** This generator's cross-port stable name. */
    public static final String STABLE_NAME = "report-export";

    public static final String ARG_MAX_ROWS = "maxRows";
    public static final String ARG_XML_NULLS = "xmlNulls";
    public static final String ARG_CSV_BOM = "csvBom";
    public static final String ARG_WRITER_PACKAGE = "writerPackage";

    /** The most rows one export answers when no {@link #ARG_MAX_ROWS} is given. */
    public static final int DEFAULT_MAX_ROWS = 100_000;

    public static final String XML_NULLS_EMPTY = "empty";
    public static final String XML_NULLS_NIL = "nil";

    /** The simple name of the shared writer. */
    public static final String WRITER_NAME = "ReportExportWriter";

    @Override
    protected Class<MetaObject> getFilterClass() {
        return MetaObject.class;
    }

    @Override
    protected String getSingleOutputFilename(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[1] + "Export.java";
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

    /**
     * The served reports, and the entity, projection and TPH subtype lists, that pass this
     * generator's {@code <filters>}.
     */
    @Override
    public boolean exportsList(MetaObject object) {
        MetaObject declared = object instanceof ReportReadModel model && model.report() != null
            ? model.report() : object;
        if (!passesFilters(declared)) return false;
        MetaObject entity = RestSurfaceGate.restShapeOf(declared);
        if (entity == null || GeneratorUtil.isAbstract(entity)) return false;
        if (GeneratorUtil.isReport(entity)) return RestSurfaceGate.emitsRestSurface(entity);
        MetaObject served = TphPlan.isTphSubtype(entity) ? TphPlan.discriminatorRoot(entity) : entity;
        return RestSurfaceGate.emitsRestSurface(served) && SpringGeneratorSupport.repositoryAppliesTo(served);
    }

    @Override
    public void execute(MetaDataLoader loader) {
        TenancyRefusal.refuseDataAccess(this, loader);
        parseArgs();
        int maxRows = Integer.parseInt(getArg(ARG_MAX_ROWS, String.valueOf(DEFAULT_MAX_ROWS)));
        if (maxRows < 1) {
            throw new GeneratorException(ARG_MAX_ROWS + " must be at least 1, got " + maxRows);
        }
        String xmlNulls = getArg(ARG_XML_NULLS, XML_NULLS_EMPTY);
        if (!XML_NULLS_EMPTY.equals(xmlNulls) && !XML_NULLS_NIL.equals(xmlNulls)) {
            throw new GeneratorException(ARG_XML_NULLS + " must be \"" + XML_NULLS_EMPTY + "\" or \""
                + XML_NULLS_NIL + "\", got \"" + xmlNulls + "\"");
        }
        boolean csvBom = Boolean.parseBoolean(getArg(ARG_CSV_BOM, "false"));
        Path outRoot = Paths.get(outDir.getAbsolutePath());

        List<MetaObject> servedReports = new ArrayList<>();
        List<MetaObject> servedLists = new ArrayList<>();
        for (MetaObject declared : loader.getMetaObjects()) {
            // The writer is shared by every served report and list, so it is built from all of them:
            // <filters> narrow that set, the run's entity selection only the per-object files.
            if (!exportsList(declared)) continue;
            MetaObject entity = RestSurfaceGate.restShapeOf(declared);
            (GeneratorUtil.isReport(entity) ? servedReports : servedLists).add(entity);
        }
        List<MetaObject> allServed = new ArrayList<>(servedReports.size() + servedLists.size());
        allServed.addAll(servedReports);
        allServed.addAll(servedLists);
        if (allServed.isEmpty()) return;

        String writerPackage = getArg(ARG_WRITER_PACKAGE, sharedPackage(allServed));
        boolean decimalsAsString = loader.getRoot().getWireFormat().decimalsAsString();
        write(null, outRoot, writerPackage, WRITER_NAME,
            writerSource(writerPackage, xmlNulls, csvBom, decimalsAsString, usesDurationCell(allServed)));
        for (MetaObject entity : servedReports) {
            if (!inEntitySelection(entity)) continue;
            String[] split = SpringNaming.splitFqn(entity.getName());
            write(entity, outRoot, split[0], split[1] + "Export",
                exportSource(entity, split[0], split[1], writerPackage, maxRows, true));
        }
        for (MetaObject entity : servedLists) {
            if (!inEntitySelection(entity)) continue;
            String[] split = SpringNaming.splitFqn(entity.getName());
            write(entity, outRoot, split[0], split[1] + "Export",
                exportSource(entity, split[0], split[1], writerPackage, maxRows, false));
        }
    }

    /**
     * The columns exported as CSV for an entity or projection list: {@code layout.dataGrid @columns}
     * when present and non-empty, else every field of {@code entity}. Never a credential
     * ({@code @secret} or {@code view.password}). Kept in one function so a later change that reads
     * an object's {@code list} view group only changes this spot.
     */
    public static List<MetaField> listExportColumns(MetaObject entity) {
        // A TPH hierarchy's rows are one union record, which carries no value-object field.
        boolean tph = TphPlan.discriminatorRoot(entity) != null;
        List<String> credentials = tph
            ? SpringGeneratorSupport.hierarchyCredentialNames(entity)
            : SpringGeneratorSupport.credentialNames(entity);
        List<MetaField> all = ancestorFirstFields(entity, tph);
        java.util.Map<String, MetaField> byName = new java.util.LinkedHashMap<>();
        for (MetaField f : all) byName.put(f.getName(), f);

        for (DataGridLayout grid : entity.getChildren(DataGridLayout.class, true)) {
            if (!grid.hasMetaAttr(DataGridLayout.ATTR_COLUMNS)) continue;
            Object raw = grid.getMetaAttr(DataGridLayout.ATTR_COLUMNS).getValue();
            List<String> colNames = new ArrayList<>();
            if (raw instanceof List<?> list) {
                for (Object item : list) if (item != null) colNames.add(item.toString());
            } else if (raw instanceof String[] arr) {
                for (String item : arr) if (item != null) colNames.add(item);
            }
            if (!colNames.isEmpty()) {
                List<MetaField> chosen = new ArrayList<>();
                Set<String> seen = new java.util.HashSet<>();
                for (String name : colNames) {
                    MetaField f = byName.get(name);
                    if (f != null && !credentials.contains(f.getName()) && seen.add(f.getName())) {
                        chosen.add(f);
                    }
                }
                if (!chosen.isEmpty()) return chosen;
            }
        }
        List<MetaField> fallback = new ArrayList<>();
        for (MetaField f : all) {
            if (!credentials.contains(f.getName())) fallback.add(f);
        }
        return fallback;
    }

    /** Declared fields ordered from root ancestor to {@code entity} so subtype CSV headers match the other ports. */
    private static List<MetaField> ancestorFirstFields(MetaObject entity, boolean scalarOnly) {
        List<MetaObject> chain = new ArrayList<>();
        for (MetaObject cur = entity; cur != null; cur = cur.getSuperObject()) chain.add(cur);
        java.util.Collections.reverse(chain);
        java.util.Map<String, MetaField> ordered = new java.util.LinkedHashMap<>();
        for (MetaObject node : chain) {
            for (MetaField f : node.getChildren(MetaField.class, false)) {
                if (f instanceof com.metaobjects.field.ObjectField) {
                    if (scalarOnly || !SpringGeneratorSupport.isValueObjectJsonbField(f)) continue;
                }
                ordered.put(f.getName(), f);
            }
        }
        return new ArrayList<>(ordered.values());
    }

    /** The package prefix every served report shares, or {@code export} when they share none. */
    static String sharedPackage(List<MetaObject> served) {
        String[] prefix = null;
        for (MetaObject entity : served) {
            String pkg = SpringNaming.splitFqn(entity.getName())[0];
            String[] parts = pkg.isEmpty() ? new String[0] : pkg.split("\\.");
            if (prefix == null) {
                prefix = parts;
                continue;
            }
            int n = 0;
            while (n < prefix.length && n < parts.length && prefix[n].equals(parts[n])) n++;
            prefix = java.util.Arrays.copyOf(prefix, n);
        }
        return prefix == null || prefix.length == 0 ? "export" : String.join(".", prefix);
    }

    private static void write(MetaObject node, Path outRoot, String pkg, String className, String source) {
        try {
            Path outFile = outRoot.resolve(pkg.replace('.', '/')).resolve(className + ".java");
            GeneratedFileWriter.write(outFile, source, node);
        } catch (IOException e) {
            throw new GeneratorException("failed writing " + className + ".java: " + e, e);
        }
    }

    // -----------------------------------------------------------------------
    // <R>Export
    // -----------------------------------------------------------------------

    private static String exportSource(MetaObject entity, String pkg, String shortName,
                                       String writerPackage, int maxRows, boolean report) {
        SpringReportExportGenerator gen = new SpringReportExportGenerator();
        SpringJavaWriter w = gen.newWriter(pkg);
        gen.writeExportClass(w, entity, pkg, shortName, writerPackage, maxRows, report);
        return w.toString();
    }

    /** The per-object {@code <Name>Export} class: its columns, its cells and its CSV (and XML for reports) bodies. */
    protected void writeExportClass(SpringJavaWriter w, MetaObject entity, String pkg, String shortName,
                                    String writerPackage, int maxRows, boolean report) {
        // A TPH subtype's rows are its base's union DTO.
        MetaObject root = TphPlan.isTphSubtype(entity) ? TphPlan.discriminatorRoot(entity) : entity;
        String[] rootSplit = SpringNaming.splitFqn(root.getName());
        String dto = SpringNaming.dtoName(rootSplit[1]);
        if (!rootSplit[0].isEmpty() && !rootSplit[0].equals(pkg)) w.use(rootSplit[0] + "." + dto);
        String className = shortName + "Export";
        List<MetaField> fields;
        if (report) {
            // A credential column is never exported: no header, no cell.
            List<String> credentials = SpringGeneratorSupport.credentialNames(entity);
            fields = new java.util.ArrayList<>();
            for (MetaField f : SpringGeneratorSupport.dtoComponentFields(entity)) {
                if (!credentials.contains(f.getName())) fields.add(f);
            }
        } else {
            fields = listExportColumns(entity);
        }
        if (!writerPackage.equals(pkg)) w.use(writerPackage + "." + WRITER_NAME);
        w.use("java.util.List");
        w.line("/**");
        if (report) {
            w.commentLine(" * GENERATED — the export of the " + shortName + " report: its columns in");
            w.commentLine(" * derived-field order, each cell's wire form, and the CSV and XML bodies. The");
        } else {
            w.commentLine(" * GENERATED — the CSV export of the " + shortName + " list: its columns,");
            w.commentLine(" * each cell's wire form, and the CSV body. The");
        }
        w.commentLine(" * route reads {@link #MAX_ROWS}; the shared {@link " + WRITER_NAME + "} writes the bytes.");
        w.commentLine(" */");
        try (var cls = w.block("public final class " + className + " {")) {
            w.line("private " + className + "() {}");
            w.blank();
            w.line("/** The most rows one export answers; one more is 400 export_too_large. */");
            w.line("public static final int MAX_ROWS = " + maxRows + ";");
            w.blank();
            if (report) {
                w.line("/** The XML root element and the report's name. */");
                w.line("public static final String ROOT = \"" + shortName + "\";");
                w.blank();
            }
            w.line(report
                ? "/** The derived fields, in order: the CSV header row and the XML element names. */"
                : "/** The exported fields, in order: the CSV header row. */");
            List<String> names = new java.util.ArrayList<>();
            for (MetaField f : fields) names.add(SpringNaming.fieldNamesOf(f).jsonLit());
            w.line("public static final List<String> FIELDS = List.of(" + String.join(", ", names) + ");");
            w.blank();
            boolean hasRenamed = report && fields.stream()
                .anyMatch(f -> !SpringNaming.fieldNamesOf(f).json().equals(f.getName()));
            if (hasRenamed) {
                List<String> xmlNames = new java.util.ArrayList<>();
                for (MetaField f : fields) xmlNames.add("\"" + JavaIdentifiers.escapeStringLiteral(f.getName()) + "\"");
                w.line("/** The XML element names (model names, independent of @jsonName). */");
                w.line("public static final List<String> XML_FIELDS = List.of(" + String.join(", ", xmlNames) + ");");
                w.blank();
            }
            writeCellsMethod(w, dto, fields);
            w.blank();
            w.line("/** The rows as RFC 4180 CSV bytes (UTF-8). */");
            try (var m = w.block("public static byte[] csv(List<" + dto + "> rows) {")) {
                w.line("return " + WRITER_NAME + ".csv(FIELDS, rows.stream().map(" + className + "::cells).toList());");
            }
            if (report) {
                w.blank();
                w.line("/** The rows as XML bytes (UTF-8, no declaration). */");
                try (var m = w.block("public static byte[] xml(List<" + dto + "> rows) {")) {
                    w.line("return " + WRITER_NAME + ".xml(ROOT, " + (hasRenamed ? "XML_FIELDS" : "FIELDS")
                        + ", rows.stream().map(" + className + "::cells).toList());");
                }
            }
        }
    }

    /** {@code cells(row)}: one row's cells in wire form, one factory call per exported field. */
    protected void writeCellsMethod(SpringJavaWriter w, String dto, List<MetaField> fields) {
        w.line("/** One row's cells in wire form: currency as integer minor units, a date as YYYY-MM-DD,");
        w.commentLine(" *  a decimal as the wire setting writes it, a boolean as true/false, null as null. */");
        try (var m = w.block("public static List<" + WRITER_NAME + ".Cell> cells(" + dto + " row) {")) {
            if (fields.isEmpty()) {
                w.line("return List.of();");
                return;
            }
            w.line("return List.of(");
            for (int i = 0; i < fields.size(); i++) {
                MetaField f = fields.get(i);
                w.continuation(WRITER_NAME + "." + cellFactory(f) + "(row." + JavaIdentifiers.escapeMember(f.getName())
                    + "())" + (i < fields.size() - 1 ? "," : ");"));
            }
        }
    }

    /** Which {@code ReportExportWriter} factory turns this field's value into a cell. */
    private static String cellFactory(MetaField f) {
        if (f.isArrayType() || f instanceof MapField || f instanceof ObjectField) return "json";
        String sub = f.getSubType();
        if (StringField.SUBTYPE_STRING.equals(sub) || EnumField.SUBTYPE_ENUM.equals(sub)
                || UriField.SUBTYPE_URI.equals(sub) || InetField.SUBTYPE_INET.equals(sub)) {
            return "text";
        }
        if (DecimalField.SUBTYPE_DECIMAL.equals(sub)) return "decimal";
        if (DurationField.SUBTYPE_DURATION.equals(sub)) return "duration";
        return "raw";
    }

    // -----------------------------------------------------------------------
    // The shared writer
    // -----------------------------------------------------------------------

    /** True when a served report has a scalar {@code field.duration} column (an array is a JSON cell). */
    static boolean usesDurationCell(List<MetaObject> served) {
        for (MetaObject entity : served) {
            List<String> credentials = SpringGeneratorSupport.credentialNames(entity);
            for (MetaField f : SpringGeneratorSupport.dtoComponentFields(entity)) {
                if (!credentials.contains(f.getName()) && "duration".equals(cellFactory(f))) return true;
            }
        }
        return false;
    }

    /**
     * The shared writer; {@code duration} adds the {@code duration(Duration)} cell factory, and is
     * set only when a served report has a scalar {@code field.duration} column, so a model without
     * one gets the writer it always got, byte for byte.
     */
    static String writerSource(String pkg, String xmlNulls, boolean csvBom, boolean decimalsAsString,
            boolean duration) {
        SpringReportExportGenerator gen = new SpringReportExportGenerator();
        SpringJavaWriter w = gen.newWriter(pkg);
        gen.writeWriterClass(w, xmlNulls, csvBom, decimalsAsString, duration);
        return w.toString();
    }

    /** The writer one generated file is written with, set to its package. */
    protected SpringJavaWriter newWriter(String pkg) {
        SpringJavaWriter w = new SpringJavaWriter();
        if (!pkg.isEmpty()) w.packageName(pkg);
        return w;
    }

    /** The shared {@code ReportExportWriter} class, verbatim but for its three settings. */
    protected void writeWriterClass(SpringJavaWriter w, String xmlNulls, boolean csvBom,
                                    boolean decimalsAsString, boolean duration) {
        for (String fqn : List.of("com.fasterxml.jackson.databind.ObjectMapper",
                "com.fasterxml.jackson.databind.SerializationFeature", "java.io.ByteArrayOutputStream",
                "java.math.BigDecimal", "java.nio.charset.StandardCharsets", "java.time.LocalDateTime",
                "java.time.LocalTime", "java.time.format.DateTimeFormatter", "java.util.List",
                "javax.xml.stream.XMLOutputFactory", "javax.xml.stream.XMLStreamException",
                "javax.xml.stream.XMLStreamWriter")) {
            w.use(fqn);
        }
        writeWriterClassDoc(w);
        try (var cls = w.block("public final class " + WRITER_NAME + " {")) {
            writeWriterSettings(w, xmlNulls, csvBom, decimalsAsString);
            w.blank();
            writeWriterCells(w);
            if (duration) {
                w.blank();
                writeDurationCell(w);
            }
            w.blank();
            writeWriterBodies(w);
        }
    }

    /** The writer's class Javadoc. */
    protected void writeWriterClassDoc(SpringJavaWriter w) {
        w.text("""
            /**
             * GENERATED — the one writer every report export shares: CSV quoting, CRLF, the byte order
             * mark constant, the formula-injection guard, and XML over the JDK's StAX writer.
             *
             * <p>The guard applies to string-valued cells only (a string, an enum symbol, a uri): a value
             * starting with {@code =}, {@code +}, {@code -}, {@code @}, TAB or CR gets a leading
             * {@code '}, then the cell is quoted if it holds a quote, comma, CR or LF. A number, a
             * decimal, a date or a boolean is never guarded, so a negative number stays a number.
             */
            """);
    }

    /** The private constructor and the three settings the writer is generated with. */
    protected void writeWriterSettings(SpringJavaWriter w, String xmlNulls, boolean csvBom, boolean decimalsAsString) {
        w.text("""
            private ReportExportWriter() {}

            /** Write a UTF-8 byte order mark before the CSV (Excel on Windows wants one). */
            """);
        w.line("public static final boolean EXPORT_CSV_BOM = " + csvBom + ";");
        w.blank();
        w.text("""
            /** Write a null field as an empty element with xsi:nil="true" (true) or as an empty element (false). */
            """);
        w.line("public static final boolean EXPORT_XML_NIL = " + XML_NULLS_NIL.equals(xmlNulls) + ";");
        w.blank();
        w.text("""
            /** The project's wire.decimals: the canonical string (true, "string") or as Jackson writes a
             *  BigDecimal number (false, "native"), so a decimal cell matches the list route. */
            """);
        w.line("public static final boolean DECIMALS_AS_STRING = " + decimalsAsString + ";");
    }

    /** The JSON mapper, the {@code Cell} type and the text, raw cell factories. */
    protected void writeWriterCells(SpringJavaWriter w) {
        w.text("""
            private static final String XSI_NS = "http://www.w3.org/2001/XMLSchema-instance";

            private static final ObjectMapper JSON = new ObjectMapper()
                .findAndRegisterModules()
                .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);

            /** One cell in wire form: its text, or null for a null; {@code guarded} marks a string-valued cell. */
            public static final class Cell {
                private final String text;
                private final boolean guarded;

                private Cell(String text, boolean guarded) {
                    this.text = text;
                    this.guarded = guarded;
                }

                public String text() {
                    return text;
                }

                public boolean guarded() {
                    return guarded;
                }
            }

            private static final Cell NULL = new Cell(null, false);

            /** A string-valued cell (string, enum symbol, uri): subject to the formula-injection guard. */
            public static Cell text(Object value) {
                return value == null ? NULL : new Cell(String.valueOf(value), true);
            }

            /** A cell that is never guarded (number, date, time, timestamp, uuid, boolean, currency).
             *  A time and a zone-less timestamp keep their seconds, as Jackson's JSR-310 serializers write them. */
            public static Cell raw(Object value) {
                if (value == null) return NULL;
                if (value instanceof LocalTime) {
                    return new Cell(((LocalTime) value).format(DateTimeFormatter.ISO_LOCAL_TIME), false);
                }
                if (value instanceof LocalDateTime) {
                    return new Cell(((LocalDateTime) value).format(DateTimeFormatter.ISO_LOCAL_DATE_TIME), false);
                }
                return new Cell(String.valueOf(value), false);
            }
            """);
    }

    /** The {@code field.duration} cell factory, written only for a model that has one. */
    protected void writeDurationCell(SpringJavaWriter w) {
        w.text("""
            /** A field.duration in its canonical ISO-8601 wire form ([-]PT[nH][nM][n[.f]S], to the
             *  nanosecond), as the list route writes it; Duration.toString() differs for a negative span. */
            public static Cell duration(java.time.Duration value) {
                if (value == null) return NULL;
                boolean negative = value.isNegative();
                java.time.Duration mag = negative ? value.negated() : value;
                long total = mag.getSeconds();
                long nanos = mag.getNano();
                if (total == 0 && nanos == 0) return new Cell("PT0S", false);
                StringBuilder b = new StringBuilder(negative ? "-PT" : "PT");
                if (total / 3600 > 0) b.append(total / 3600).append('H');
                if (total % 3600 / 60 > 0) b.append(total % 3600 / 60).append('M');
                if (total % 60 > 0 || nanos > 0) {
                    b.append(total % 60);
                    if (nanos > 0) {
                        String digits = Long.toString(nanos);
                        b.append('.').append(("000000000".substring(digits.length()) + digits).replaceAll("0+$", ""));
                    }
                    b.append('S');
                }
                return new Cell(b.toString(), false);
            }
            """);
    }

    /** The decimal and JSON cell factories, then the CSV and XML bodies. */
    protected void writeWriterBodies(SpringJavaWriter w) {
        w.text("""
            /** A decimal as the wire setting writes it: under "string" canonical plain notation (no
             *  exponent, no trailing fraction zeros, zero as 0), under "native" as Jackson writes it. */
            public static Cell decimal(BigDecimal value) {
                if (value == null) return NULL;
                if (!DECIMALS_AS_STRING) return new Cell(value.toString(), false);
                return new Cell(value.signum() == 0 ? "0" : value.stripTrailingZeros().toPlainString(), false);
            }

            /** An array or a map, as compact JSON text. */
            public static Cell json(Object value) {
                if (value == null) return NULL;
                try {
                    return new Cell(JSON.writeValueAsString(value), false);
                } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                    throw new IllegalStateException("cannot write a report cell as JSON: " + e.getMessage(), e);
                }
            }

            // -----------------------------------------------------------------------
            // CSV
            // -----------------------------------------------------------------------

            /** RFC 4180 CSV: a header row, then one record per row, CRLF after every record. */
            public static byte[] csv(List<String> names, List<List<Cell>> rows) {
                StringBuilder out = new StringBuilder();
                if (EXPORT_CSV_BOM) out.append('\\uFEFF');
                for (int i = 0; i < names.size(); i++) {
                    if (i > 0) out.append(',');
                    out.append(quote(names.get(i)));
                }
                out.append("\\r\\n");
                for (List<Cell> row : rows) {
                    for (int i = 0; i < row.size(); i++) {
                        if (i > 0) out.append(',');
                        out.append(csvCell(row.get(i)));
                    }
                    out.append("\\r\\n");
                }
                return out.toString().getBytes(StandardCharsets.UTF_8);
            }

            /** One cell: null is empty, a guarded string is prefixed with an apostrophe when it starts
             *  like a formula, then the text is quoted when it needs to be. */
            static String csvCell(Cell cell) {
                String value = cell.text();
                if (value == null) return "";
                if (cell.guarded() && !value.isEmpty()) {
                    char first = value.charAt(0);
                    if (first == '=' || first == '+' || first == '-' || first == '@' || first == '\\t' || first == '\\r') {
                        value = "'" + value;
                    }
                }
                return quote(value);
            }

            private static String quote(String value) {
                boolean needs = false;
                for (int i = 0; i < value.length(); i++) {
                    char c = value.charAt(i);
                    if (c == '"' || c == ',' || c == '\\r' || c == '\\n') {
                        needs = true;
                        break;
                    }
                }
                return needs ? "\\"" + value.replace("\\"", "\\"\\"") + "\\"" : value;
            }

            // -----------------------------------------------------------------------
            // XML
            // -----------------------------------------------------------------------

            /** {@code <root><row><field>value</field>...</row>...</root>}: UTF-8, no declaration, no indentation. */
            public static byte[] xml(String root, List<String> names, List<List<Cell>> rows) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                try {
                    XMLStreamWriter w = XMLOutputFactory.newFactory().createXMLStreamWriter(bytes, "UTF-8");
                    w.writeStartElement(root);
                    if (EXPORT_XML_NIL) w.writeNamespace("xsi", XSI_NS);
                    for (List<Cell> row : rows) {
                        w.writeStartElement("row");
                        for (int i = 0; i < names.size(); i++) {
                            String value = row.get(i).text();
                            if (value == null) {
                                w.writeEmptyElement(names.get(i));
                                if (EXPORT_XML_NIL) w.writeAttribute("xsi", XSI_NS, "nil", "true");
                            } else {
                                w.writeStartElement(names.get(i));
                                w.writeCharacters(xmlText(value));
                                w.writeEndElement();
                            }
                        }
                        w.writeEndElement();
                    }
                    w.writeEndElement();
                    w.close();
                } catch (XMLStreamException e) {
                    throw new IllegalStateException("cannot write the report as XML: " + e.getMessage(), e);
                }
                return bytes.toByteArray();
            }

            /** A character XML 1.0 cannot hold becomes U+FFFD; the writer escapes {@code & < >}. */
            private static String xmlText(String value) {
                StringBuilder out = null;
                for (int i = 0; i < value.length(); i++) {
                    char c = value.charAt(i);
                    boolean ok = c == '\\t' || c == '\\n' || c == '\\r' || (c >= 0x20 && c <= 0xD7FF)
                        || (c >= 0xE000 && c <= 0xFFFD) || Character.isSurrogate(c);
                    if (!ok && out == null) {
                        out = new StringBuilder(value.length()).append(value, 0, i);
                    }
                    if (out != null) out.append(ok ? c : '\\uFFFD');
                }
                return out == null ? value : out.toString();
            }
            """);
    }
}
