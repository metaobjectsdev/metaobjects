package com.metaobjects.spring;

import com.metaobjects.MetaRoot;
import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.EnumDefaults;
import com.metaobjects.config.MigrateSettings;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.config.TimersSettings;
import com.metaobjects.config.WireFormat;
import com.metaobjects.database.ColumnNaming;
import com.metaobjects.database.EnumLength;
import com.metaobjects.database.PhysicalNaming;
import com.metaobjects.field.MetaField;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.source.MetaSource;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.context.ConfigurationPropertiesAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

import java.io.IOException;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.jar.JarEntry;
import java.util.jar.JarOutputStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Verifies that {@link MetaDataLoaderConfiguration} applies every {@code .metaobjects/config.json}
 * setting identically whether the file is loaded from the classpath (a packaged application) or
 * from disk ({@code file:}), and that a missing, malformed, or invalid config stops startup with a
 * message naming the file and setting.
 */
public class MetaDataLoaderConfigurationProjectSettingsTest {

    private static final String FULL_CONFIG = """
            {
              "schema_version": 1,
              "sources": [{ "path": "metaobjects" }],
              "pending_in_git": true,
              "naming": {
                "columns": "literal",
                "tables": "literal",
                "collections": "none"
              },
              "wire": {
                "decimals": "string",
                "nullMembers": "omit",
                "durations": "iso"
              },
              "enums": {
                "maxLength": 64
              },
              "api": {
                "pagination": { "defaultLimit": 25, "maxLimit": 200 },
                "unknownFields": "drop",
                "guard": "required",
                "rowCheck": "on"
              },
              "tenancy": {
                "field": "tenantId"
              },
              "rules": {
                "permissions": { "names": "require" },
                "lifecycle": { "create": "any", "commands": "none" }
              },
              "verify": {
                "handEdits": "fail",
                "lifecycle": { "unreachable": "error" },
                "requirements": { "missing": "off", "verified": "required" }
              },
              "migrate": {
                "foreignKeyIndexes": true,
                "conventions": "efcore",
                "dialect": "postgres"
              },
              "timers": {
                "generate": true
              }
            }
            """;

    private static final String MODEL = """
            {
              "metadata.root": {
                "package": "acme::sales",
                "children": [
                  {
                    "object.entity": {
                      "name": "OrderItem",
                      "children": [
                        { "source.rdb": {} },
                        { "field.long": { "name": "id" } },
                        { "field.string": { "name": "unitCode", "@maxLength": 32 } },
                        { "field.decimal": { "name": "unitPrice" } },
                        { "field.enum": { "name": "itemStatus", "@values": ["OPEN", "CLOSED"] } },
                        { "identity.primary": { "name": "pk", "@fields": ["id"] } }
                      ]
                    }
                  }
                ]
              }
            }
            """;

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(
            MetaDataAutoConfiguration.class, ConfigurationPropertiesAutoConfiguration.class));

    private record AppliedSettings(
            String namingColumns,
            String namingTables,
            String namingCollections,
            String resolvedColumn,
            String resolvedTable,
            WireFormat wireFormat,
            Long enumMaxLength,
            Long resolvedEnumMaxLength,
            ApiSettings apiSettings,
            boolean tenancySet,
            RulesSettings rulesSettings,
            boolean migrateForeignKeyIndexes,
            String migrateConventions,
            String migrateDialect,
            TimersSettings timersSettings) {

        static AppliedSettings capture(MetaDataLoader loader) {
            MetaRoot root = loader.getRoot();
            MetaObject entity = loader.getMetaObjectByName("acme::sales::OrderItem");
            MetaField<?> unitCode = entity.getMetaField("unitCode");
            MetaField<?> itemStatus = entity.getMetaField("itemStatus");
            MetaSource source = entity.getChildren(MetaSource.class).get(0);
            PhysicalNaming naming = PhysicalNaming.of(entity);
            EnumDefaults enums = EnumDefaults.of(itemStatus);
            MigrateSettings migrate = MigrateSettings.of(entity);
            return new AppliedSettings(
                naming.columns(),
                naming.tables(),
                naming.collections(),
                ColumnNaming.resolve(unitCode),
                source.getPhysicalName(),
                WireFormat.of(entity),
                enums.getMaxLength(),
                EnumLength.resolveMaxLength(itemStatus),
                ApiSettings.of(entity),
                root.isTenancySet(),
                root.getRulesSettings(),
                migrate.isForeignKeyIndexes(),
                migrate.getConventions(),
                migrate.getDialect(),
                TimersSettings.of(entity));
        }
    }

    private Path createPackagedJar(String configJson) throws IOException {
        Path jar = tmp.newFile("packaged-app.jar").toPath();
        try (JarOutputStream out = new JarOutputStream(Files.newOutputStream(jar))) {
            writeEntry(out, "metadata/meta.order.json", MODEL);
            if (configJson != null) {
                writeEntry(out, ".metaobjects/config.json", configJson);
            }
        }
        return jar;
    }

    private static void writeEntry(JarOutputStream out, String name, String content) throws IOException {
        out.putNextEntry(new JarEntry(name));
        out.write(content.getBytes(StandardCharsets.UTF_8));
        out.closeEntry();
    }

    private AppliedSettings loadFromProperties(ClassLoader cl, String... properties) {
        ClassLoader previous = Thread.currentThread().getContextClassLoader();
        AppliedSettings[] captured = new AppliedSettings[1];
        try {
            if (cl != null) Thread.currentThread().setContextClassLoader(cl);
            runner.withPropertyValues(properties).run(ctx -> {
                assertThat(ctx).hasNotFailed();
                captured[0] = AppliedSettings.capture(ctx.getBean(MetaDataLoader.class));
            });
        } finally {
            Thread.currentThread().setContextClassLoader(previous);
        }
        return captured[0];
    }

    private static String fullMessageChain(Throwable t) {
        StringBuilder sb = new StringBuilder();
        for (Throwable cur = t; cur != null; cur = cur.getCause()) {
            if (cur.getMessage() != null) {
                if (!sb.isEmpty()) sb.append(" | ");
                sb.append(cur.getMessage());
            }
        }
        return sb.toString();
    }

    private Throwable runExpectingFailure(ClassLoader cl, String... properties) {
        ClassLoader previous = Thread.currentThread().getContextClassLoader();
        Throwable[] failure = new Throwable[1];
        try {
            if (cl != null) Thread.currentThread().setContextClassLoader(cl);
            runner.withPropertyValues(properties).run(ctx -> {
                assertThat(ctx).hasFailed();
                failure[0] = ctx.getStartupFailure();
            });
        } finally {
            Thread.currentThread().setContextClassLoader(previous);
        }
        return failure[0];
    }

    @Test
    public void classpathAndFileProjectConfigApplyIdenticalSettings() throws Exception {
        // 1. On-disk project layout: file: metadata source + file: config.json.
        Path diskProject = tmp.newFolder("disk-project").toPath();
        Files.createDirectories(diskProject.resolve(".metaobjects"));
        Files.createDirectories(diskProject.resolve("metaobjects"));
        Path diskConfig = diskProject.resolve(".metaobjects/config.json");
        Path diskModel = diskProject.resolve("metaobjects/meta.order.json");
        Files.writeString(diskConfig, FULL_CONFIG, StandardCharsets.UTF_8);
        Files.writeString(diskModel, MODEL, StandardCharsets.UTF_8);

        AppliedSettings fromFileProperty = loadFromProperties(null,
            "metaobjects.metadata-sources=" + diskModel.toUri(),
            "metaobjects.physical-naming-config=" + diskConfig.toUri());
        AppliedSettings fromDiskWalk = loadFromProperties(null,
            "metaobjects.metadata-sources=" + diskModel.toUri());

        // 2. Packaged jar on classpath: both default classpath:.metaobjects/config.json and explicit classpath:.
        Path jar = createPackagedJar(FULL_CONFIG);
        AppliedSettings fromClasspathExplicit;
        AppliedSettings fromClasspathDefault;
        AppliedSettings fromDetachedFileConfig;
        try (URLClassLoader cl = new URLClassLoader(new URL[] { jar.toUri().toURL() },
                Thread.currentThread().getContextClassLoader())) {
            fromClasspathExplicit = loadFromProperties(cl,
                "metaobjects.metadata-sources=model:resource:metadata/meta.order.json",
                "metaobjects.physical-naming-config=classpath:.metaobjects/config.json");
            fromClasspathDefault = loadFromProperties(cl,
                "metaobjects.metadata-sources=model:resource:metadata/meta.order.json");
            fromDetachedFileConfig = loadFromProperties(cl,
                "metaobjects.metadata-sources=model:resource:metadata/meta.order.json",
                "metaobjects.physical-naming-config=" + diskConfig.toUri());
        }

        // Every setting must take its configured non-default value on disk first...
        assertThat(fromFileProperty.namingColumns()).isEqualTo("literal");
        assertThat(fromFileProperty.namingTables()).isEqualTo("literal");
        assertThat(fromFileProperty.namingCollections()).isEqualTo("none");
        assertThat(fromFileProperty.resolvedColumn()).isEqualTo("unitCode");
        assertThat(fromFileProperty.resolvedTable()).isEqualTo("OrderItems");
        assertThat(fromFileProperty.wireFormat())
            .isEqualTo(new WireFormat(WireFormat.Decimals.STRING, WireFormat.NullMembers.OMIT, WireFormat.Durations.ISO));
        assertThat(fromFileProperty.enumMaxLength()).isEqualTo(64L);
        assertThat(fromFileProperty.resolvedEnumMaxLength()).isEqualTo(64L);
        assertThat(fromFileProperty.apiSettings())
            .isEqualTo(new ApiSettings(new ApiSettings.Pagination(25, 200),
                ApiSettings.UnknownFields.DROP, ApiSettings.Guard.REQUIRED, true));
        assertThat(fromFileProperty.tenancySet()).isTrue();
        assertThat(fromFileProperty.rulesSettings())
            .isEqualTo(new RulesSettings(
                RulesSettings.PermissionNames.REQUIRE,
                RulesSettings.LifecycleCreate.ANY,
                RulesSettings.LifecycleCommands.NONE,
                RulesSettings.LifecycleUnreachable.ERROR,
                RulesSettings.RequirementsMissing.OFF,
                RulesSettings.RequirementsVerified.REQUIRED));
        assertThat(fromFileProperty.migrateForeignKeyIndexes()).isTrue();
        assertThat(fromFileProperty.migrateConventions()).isEqualTo("efcore");
        assertThat(fromFileProperty.migrateDialect()).isEqualTo("postgres");
        assertThat(fromFileProperty.timersSettings()).isEqualTo(new TimersSettings(true));

        // ...and every classpath: and file: load of the same config must produce the exact same settings.
        assertThat(fromDiskWalk).isEqualTo(fromFileProperty);
        assertThat(fromClasspathExplicit).isEqualTo(fromFileProperty);
        assertThat(fromClasspathDefault).isEqualTo(fromFileProperty);
        assertThat(fromDetachedFileConfig).isEqualTo(fromFileProperty);
    }

    @Test
    public void missingNamedClasspathOrFileConfigStopsStartupNamingTheLocation() {
        String missingClasspath = "classpath:does-not-exist/config.json";
        Throwable cpFailure = runExpectingFailure(null,
            "metaobjects.physical-naming-config=" + missingClasspath);
        assertThat(fullMessageChain(cpFailure))
            .contains("metaobjects.physical-naming-config")
            .contains(missingClasspath);

        String missingFile = "file:" + tmp.getRoot().toPath().resolve("missing/config.json");
        Throwable fileFailure = runExpectingFailure(null,
            "metaobjects.physical-naming-config=" + missingFile);
        assertThat(fullMessageChain(fileFailure))
            .contains("metaobjects.physical-naming-config")
            .contains(missingFile);
    }

    @Test
    public void malformedConfigStopsStartupNamingTheFile() throws Exception {
        Path badJar = createPackagedJar("{ not valid json");
        try (URLClassLoader cl = new URLClassLoader(new URL[] { badJar.toUri().toURL() },
                Thread.currentThread().getContextClassLoader())) {
            Throwable failure = runExpectingFailure(cl,
                "metaobjects.metadata-sources=model:resource:metadata/meta.order.json");
            assertThat(fullMessageChain(failure))
                .contains("classpath:.metaobjects/config.json");
        }

        Path badFile = tmp.newFile("bad-config.json").toPath();
        Files.writeString(badFile, "{ not valid json", StandardCharsets.UTF_8);
        String fileUri = badFile.toUri().toString();
        Throwable fileFailure = runExpectingFailure(null,
            "metaobjects.physical-naming-config=" + fileUri);
        assertThat(fullMessageChain(fileFailure)).contains(fileUri);
    }

    @Test
    public void invalidSettingValueStopsStartupNamingBothFileAndSetting() throws Exception {
        String[][] cases = {
            { "{\"schema_version\":1,\"naming\":{\"columns\":\"unknown-rule\"}}", "naming.columns" },
            { "{\"schema_version\":1,\"wire\":{\"decimals\":\"float\"}}", "wire.decimals" },
            { "{\"schema_version\":1,\"enums\":{\"maxLength\":0}}", "enums.maxLength" },
            { "{\"schema_version\":1,\"api\":{\"unknownFields\":\"ignore\"}}", "api.unknownFields" },
            { "{\"schema_version\":1,\"api\":{\"rowCheck\":\"on\"}}", "api.rowCheck" },
            { "{\"schema_version\":1,\"timers\":{\"generate\":\"yes\"}}", "timers.generate" },
            { "{\"schema_version\":1,\"rules\":{\"permissions\":{\"names\":\"strict\"}}}", "rules.permissions.names" },
        };

        for (int i = 0; i < cases.length; i++) {
            String json = cases[i][0];
            String setting = cases[i][1];

            // Classpath config
            Path jar = tmp.newFile("invalid-cp-" + i + ".jar").toPath();
            try (JarOutputStream out = new JarOutputStream(Files.newOutputStream(jar))) {
                writeEntry(out, "metadata/meta.order.json", MODEL);
                writeEntry(out, ".metaobjects/config.json", json);
            }
            try (URLClassLoader cl = new URLClassLoader(new URL[] { jar.toUri().toURL() },
                    Thread.currentThread().getContextClassLoader())) {
                Throwable cpFailure = runExpectingFailure(cl,
                    "metaobjects.metadata-sources=model:resource:metadata/meta.order.json");
                assertThat(fullMessageChain(cpFailure))
                    .as("classpath error for %s", setting)
                    .contains("classpath:.metaobjects/config.json")
                    .contains(setting);
            }

            // File config
            Path file = tmp.newFile("invalid-file-" + i + ".json").toPath();
            Files.writeString(file, json, StandardCharsets.UTF_8);
            String fileUri = file.toUri().toString();
            Throwable fileFailure = runExpectingFailure(null,
                "metaobjects.physical-naming-config=" + fileUri);
            assertThat(fullMessageChain(fileFailure))
                .as("file error for %s", setting)
                .contains(fileUri)
                .contains(setting);
        }
    }

    @Test
    public void directoryNamedAsConfigStopsStartupNamingThePath() throws Exception {
        Path dir = tmp.newFolder("not-a-file").toPath();
        Throwable failure = runExpectingFailure(null,
            "metaobjects.physical-naming-config=" + dir);
        assertThat(fullMessageChain(failure))
            .contains("metaobjects.physical-naming-config")
            .contains(dir.toString());
    }

    @Test
    public void metadataSourcesResolvesClasspathInJarFileUriAndPlainPathAndRejectsMissing() throws Exception {
        // Classpath entry inside a packaged jar (the syntax shown in MetaDataLoaderConfiguration's Javadoc).
        Path jar = createPackagedJar(FULL_CONFIG);
        try (URLClassLoader cl = new URLClassLoader(new URL[] { jar.toUri().toURL() },
                Thread.currentThread().getContextClassLoader())) {
            AppliedSettings fromJar = loadFromProperties(cl,
                "metaobjects.metadata-sources=classpath:metadata/meta.order.json");
            assertThat(fromJar.resolvedColumn()).isEqualTo("unitCode");
            assertThat(fromJar.wireFormat().decimalsAsString()).isTrue();
        }

        // file: URI and plain filesystem path.
        Path diskProject = tmp.newFolder("sources-disk").toPath();
        Files.createDirectories(diskProject.resolve(".metaobjects"));
        Files.createDirectories(diskProject.resolve("metaobjects"));
        Files.writeString(diskProject.resolve(".metaobjects/config.json"), FULL_CONFIG, StandardCharsets.UTF_8);
        Path diskModel = diskProject.resolve("metaobjects/meta.order.json");
        Files.writeString(diskModel, MODEL, StandardCharsets.UTF_8);

        AppliedSettings fromFileUri = loadFromProperties(null,
            "metaobjects.metadata-sources=" + diskModel.toUri());
        AppliedSettings fromPlainPath = loadFromProperties(null,
            "metaobjects.metadata-sources=" + diskModel);
        assertThat(fromPlainPath).isEqualTo(fromFileUri);

        // Missing entries (classpath:, file:, plain path) stop startup and name the entry.
        String missingClasspath = "classpath:metadata/does-not-exist.json";
        assertThat(fullMessageChain(runExpectingFailure(null,
            "metaobjects.metadata-sources=" + missingClasspath)))
            .contains(missingClasspath);

        Path missingPath = tmp.getRoot().toPath().resolve("missing-meta.json");
        String missingFileUri = missingPath.toUri().toString();
        assertThat(fullMessageChain(runExpectingFailure(null,
            "metaobjects.metadata-sources=" + missingFileUri)))
            .contains(missingFileUri);

        assertThat(fullMessageChain(runExpectingFailure(null,
            "metaobjects.metadata-sources=" + missingPath)))
            .contains(missingPath.toString());
    }

    @Test
    public void absentDefaultLocationStartsSilentlyWithDefaults() throws Exception {
        Path jar = createPackagedJar(null);
        AppliedSettings settings;
        try (URLClassLoader cl = new URLClassLoader(new URL[] { jar.toUri().toURL() },
                Thread.currentThread().getContextClassLoader())) {
            settings = loadFromProperties(cl,
                "metaobjects.metadata-sources=model:resource:metadata/meta.order.json");
        }
        assertThat(settings.namingColumns()).isEqualTo(PhysicalNaming.DEFAULT.columns());
        assertThat(settings.namingTables()).isEqualTo(PhysicalNaming.DEFAULT.tables());
        assertThat(settings.wireFormat()).isEqualTo(WireFormat.DEFAULT);
        assertThat(settings.enumMaxLength()).isNull();
        assertThat(settings.apiSettings()).isEqualTo(ApiSettings.DEFAULT);
        assertThat(settings.tenancySet()).isFalse();
        assertThat(settings.rulesSettings()).isEqualTo(RulesSettings.DEFAULT);
        assertThat(settings.migrateForeignKeyIndexes()).isFalse();
        assertThat(settings.timersSettings()).isEqualTo(TimersSettings.DEFAULT);
    }
}
