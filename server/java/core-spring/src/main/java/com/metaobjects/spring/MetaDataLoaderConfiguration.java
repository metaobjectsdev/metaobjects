package com.metaobjects.spring;

import com.metaobjects.config.Dependencies;
import com.metaobjects.config.DependencySet;
import com.metaobjects.config.NeutralConfig;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;

import com.metaobjects.registry.MetaDataTypeProvider;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.DefaultResourceLoader;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Example Spring configuration showing how to set up MetaDataLoaders as beans.
 *
 * <p>When {@code classpath:.metaobjects/deps.lock.json} is present (shipped by {@code metaobjects:generate}),
 * the application loader also loads the committed dependency snapshot under
 * {@code classpath:.metaobjects/deps/} before the configured sources, verified as the build-time path is
 * (FR-023).</p>
 * 
 * <p>Spring Boot applications can use this pattern to automatically configure
 * MetaDataLoaders that will be discovered and registered by {@link MetaDataAutoConfiguration}.</p>
 * 
 * <p><strong>application.yml Example:</strong></p>
 * <pre>{@code
 * metaobjects:
 *   metadata-sources:
 *     - "classpath:metadata/core-metadata.json"
 *     - "classpath:metadata/user-metadata.json"
 *     - "file:/path/to/external-metadata.xml"
 *   auto-attrs: true
 *   strict: false
 *   # ADR-0058 — this classpath runtime has no project directory, so give it the
 *   # project's .metaobjects/config.json directly (a FILE location, never a bare rule).
 *   physical-naming-config: "classpath:.metaobjects/config.json"
 * }</pre>
 * 
 * <p><strong>Project vocabulary:</strong> declare each {@link MetaDataTypeProvider} as a bean
 * ({@code @Bean MetaDataTypeProvider contactVocabulary() { return new ContactVocabulary(); }})
 * and the application loader composes it.</p>
 *
 * <p><strong>Or use @Bean methods directly:</strong></p>
 * <pre>{@code
 * @Configuration
 * public class MyMetaDataConfig {
 *
 *     @Bean
 *     public MetaDataLoader userMetaDataLoader() {
 *         return MetaDataLoader.fromUris("userLoader", List.of(
 *             URI.create("classpath:metadata/users.json")
 *         ));
 *     }
 * }
 * }</pre>
 * 
 * @since 6.0.0
 */
@Configuration
@ConfigurationProperties(prefix = "metaobjects")
public class MetaDataLoaderConfiguration {
    
    private List<String> metadataSources = new ArrayList<>();
    private boolean autoAttrs = true;
    private boolean strict = false;
    private boolean verbose = false;

    /**
     * ADR-0058 — where to read the project's {@code .metaobjects/config.json} from, for a runtime
     * that loads metadata off the classpath and so has no project directory to walk up from. A
     * Spring resource location pointing at the {@code .metaobjects/config.json} FILE itself
     * (never a directory) — e.g. {@code classpath:.metaobjects/config.json} or
     * {@code file:/opt/app/.metaobjects/config.json}. Parsed once with {@link NeutralConfig} and
     * applied through {@link com.metaobjects.config.ProjectSettings#apply}; never a bare rule
     * value ({@code naming.columns}/{@code naming.tables}) configured here directly — ADR-0058
     * removed every such setter. Accepts a Spring location ({@code classpath:}, {@code file:}) or
     * a plain file path. Absent means {@code classpath:.metaobjects/config.json} when that resource
     * exists, else the on-disk walk above {@code file:} metadata sources, else defaults with one
     * WARN.
     */
    private String physicalNamingConfig;

    /**
     * A project's own vocabulary: every {@link MetaDataTypeProvider} bean in the context, in
     * {@code @Order} order, is composed after the metamodel set into the application loader's
     * registry (sealed and strict, like the default). Null when this class is built by hand.
     */
    @Autowired(required = false)
    private ObjectProvider<MetaDataTypeProvider> typeProviders;

    /**
     * Creates MetaDataLoader from application properties.
     *
     * <p>This bean will be automatically discovered and registered by
     * {@link MetaDataAutoConfiguration}.</p>
     */
    @Bean
    @ConditionalOnMissingBean(MetaDataLoader.class)
    public MetaDataLoader applicationMetaDataLoader() throws Exception {
        if (metadataSources.isEmpty()) {
            // Default: look for metadata files in classpath
            metadataSources = discoverDefaultMetadataSources();
        }

        NeutralConfig projectConfig = readProjectConfig();
        DependencySet dependencies = resolveDependencies(projectConfig);

        if (metadataSources.isEmpty() && dependencies.isEmpty()) {
            // No metadata sources and no dependencies - return null so it's optional
            return null;
        }

        // Convert string sources to URIs through locate(...), so classpath:, file:, plain
        // file paths, and existing model:/types: URIs all resolve cleanly.
        List<URI> sourceURIs = new ArrayList<>();
        for (String source : metadataSources) {
            sourceURIs.add(resolveSourceUri(source));
        }

        // Build a loader via the unified factory (init + load + register in one call).
        // Preserve the pre-unification strict=true default (the no-options
        // fromUris overload routes through createManual which uses strict=false).
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        if (typeProviders != null) {
            opts.setProviders(typeProviders.orderedStream().toList());
        }
        // Pass the already-parsed project config once so every setting (physical naming, wire
        // format, enum defaults, API settings, tenancy flag, rules, migrate, timers) is applied
        // through ProjectSettings.apply, whatever location the config came from.
        return MetaDataLoader.fromUrisWithConfig("applicationLoader", sourceURIs, opts, projectConfig,
                dependencies);
    }

    /** Where the committed dependency lock is read from (FR-023). Its presence is what turns the load on. */
    static final String DEPENDENCY_LOCK_LOCATION = "classpath:.metaobjects/" + Dependencies.LOCK_FILE;

    /** Where a dependency's committed snapshot artifact is read from, beside the lock. */
    static final String DEPENDENCY_SNAPSHOT_LOCATION = "classpath:.metaobjects/" + Dependencies.DEPS_DIR + "/";

    /**
     * FR-023 — the project's metadata dependencies, from the committed snapshot on the classpath
     * ({@code metaobjects:generate} ships {@code .metaobjects/deps.lock.json} and
     * {@code .metaobjects/deps/**} as resources). The lock is the trigger: with no lock on the classpath
     * and no dependency declared in {@code projectConfig}, nothing is loaded and nothing changes. Verified
     * exactly as at build time — same hash check, same error codes, same imported-is-load-only scoping —
     * so an app whose entity {@code extends} an imported node boots, and a stale or missing snapshot
     * fails at boot rather than as an unresolved {@code extends}.
     */
    DependencySet resolveDependencies(NeutralConfig projectConfig) throws IOException {
        Resource lockResource = locate(DEPENDENCY_LOCK_LOCATION);
        Optional<Map<String, Dependencies.LockEntry>> lock = Optional.empty();
        if (lockResource.exists()) {
            String text;
            try (InputStream in = lockResource.getInputStream()) {
                text = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            }
            lock = Optional.of(Dependencies.parseLock(text, DEPENDENCY_LOCK_LOCATION));
        }
        return DependencySet.ofSnapshot(Optional.ofNullable(projectConfig), lock, new Dependencies.SnapshotReader() {
            @Override
            public byte[] read(String name, String artifact) throws IOException {
                Resource resource = locate(location(name, artifact));
                if (!resource.exists()) throw new IOException(location(name, artifact) + " does not exist");
                try (InputStream in = resource.getInputStream()) {
                    return in.readAllBytes();
                }
            }

            @Override
            public String describe(String name, String artifact) {
                return location(name, artifact);
            }

            private String location(String name, String artifact) {
                return DEPENDENCY_SNAPSHOT_LOCATION + name + "/" + artifact;
            }
        });
    }

    /** The default location read when {@code metaobjects.physical-naming-config} is unset. */
    static final String DEFAULT_PHYSICAL_NAMING_CONFIG = "classpath:.metaobjects/config.json";

    /**
     * Reads the project's {@code .metaobjects/config.json} once from {@link #physicalNamingConfig}
     * (a {@code classpath:}/{@code file:}/URL location, or a plain file path), else from
     * {@value #DEFAULT_PHYSICAL_NAMING_CONFIG} when that resource exists, else {@code null} (the
     * loader then walks up from a {@code file:} source and warns once if it finds nothing). A
     * configured location that does not exist or cannot be read, or any malformed/invalid config,
     * fails startup naming the location and setting. All parsed settings are applied to the loaded
     * root via {@link com.metaobjects.config.ProjectSettings#apply}, and its {@code dependencies}
     * are what the lock on the classpath is checked against.
     */
    private NeutralConfig readProjectConfig() {
        String location = physicalNamingConfig;
        boolean explicit = location != null && !location.isBlank();
        if (!explicit) location = DEFAULT_PHYSICAL_NAMING_CONFIG;
        String trimmed = location.trim();
        Resource resource = locate(trimmed);
        if (!resource.exists()) {
            if (explicit) {
                throw new IllegalStateException("metaobjects.physical-naming-config points at "
                    + trimmed + ", which does not exist");
            }
            return null;
        }
        String content;
        try (InputStream in = resource.getInputStream()) {
            content = new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            String source = explicit
                ? "metaobjects.physical-naming-config (" + trimmed + ")"
                : trimmed;
            throw new IllegalStateException("Failed to read project config from "
                + source + ": " + e.getMessage(), e);
        }
        return NeutralConfig.parse(content, trimmed);
    }

    /**
     * Resolves one {@code metaobjects.metadata-sources} entry through {@link #locate(String)} so
     * {@code classpath:} (including resources inside a JAR), {@code file:}, and plain file paths
     * all work, while existing {@code model:}/{@code types:} URIs pass through. A missing or
     * unreadable named entry stops startup and names the entry.
     */
    private static URI resolveSourceUri(String source) throws IOException {
        String trimmed = source == null ? "" : source.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalStateException("metaobjects.metadata-sources contains a blank entry");
        }
        if (trimmed.startsWith("model:") || trimmed.startsWith("types:")) {
            return URI.create(trimmed);
        }
        Resource resource = locate(trimmed);
        if (!resource.exists()) {
            throw new IllegalStateException("metaobjects.metadata-sources points at "
                + trimmed + ", which does not exist");
        }
        if (trimmed.startsWith("classpath:")) {
            String path = trimmed.substring("classpath:".length());
            while (path.startsWith("/")) path = path.substring(1);
            return URIHelper.constructURI(URIHelper.URI_TYPE_MODEL, URIHelper.URI_SOURCE_RESOURCE, path);
        }
        if (resource.isFile() && resource.getFile().isDirectory()) {
            throw new IllegalStateException("metaobjects.metadata-sources points at "
                + trimmed + ", which is a directory");
        }
        return resource.getURI();
    }

    /** A Spring location when it has a scheme, otherwise a file-system path. */
    private static Resource locate(String location) {
        DefaultResourceLoader loader = new DefaultResourceLoader();
        if (location.startsWith("classpath:") || location.matches("^[A-Za-z][A-Za-z0-9+.-]+:.*")) {
            return loader.getResource(location);
        }
        return new FileSystemResource(location);
    }

    /**
     * Example: Database metadata loader bean
     * 
     * This shows how to create specialized loaders for different data sources.
     */
    // @Bean
    // public MetaDataLoader databaseMetaDataLoader(DataSource dataSource) {
    //     DatabaseMetaDataLoader loader = new DatabaseMetaDataLoader("dbLoader", dataSource);
    //     loader.init();
    //     return loader;
    // }
    
    /**
     * Example: External file system loader
     */
    // @Bean
    // @ConditionalOnProperty("metaobjects.external-path")
    // public MetaDataLoader externalMetaDataLoader(@Value("${metaobjects.external-path}") String path) {
    //     return MetaDataLoader.fromUris("externalLoader", List.of(URI.create("file:" + path)));
    // }
    
    /**
     * Discover default metadata sources from classpath
     */
    private List<String> discoverDefaultMetadataSources() {
        List<String> sources = new ArrayList<>();
        PathMatchingResourcePatternResolver resolver = new PathMatchingResourcePatternResolver();
        
        try {
            // Look for common metadata file patterns
            String[] patterns = {
                "classpath*:metadata/*.json",
                "classpath*:metadata/*.xml", 
                "classpath*:META-INF/metadata/*.json",
                "classpath*:META-INF/metadata/*.xml"
            };
            
            for (String pattern : patterns) {
                Resource[] resources = resolver.getResources(pattern);
                for (Resource resource : resources) {
                    sources.add(resource.getURI().toString());
                }
            }
        } catch (Exception e) {
            // Ignore discovery errors - sources will be empty
        }
        
        return sources;
    }
    
    // Property setters for Spring Boot configuration binding
    public List<String> getMetadataSources() { return metadataSources; }
    public void setMetadataSources(List<String> metadataSources) { this.metadataSources = metadataSources; }
    
    public boolean isAutoAttrs() { return autoAttrs; }
    public void setAutoAttrs(boolean autoAttrs) { this.autoAttrs = autoAttrs; }
    
    public boolean isStrict() { return strict; }
    public void setStrict(boolean strict) { this.strict = strict; }
    
    public boolean isVerbose() { return verbose; }
    public void setVerbose(boolean verbose) { this.verbose = verbose; }

    public String getPhysicalNamingConfig() { return physicalNamingConfig; }
    public void setPhysicalNamingConfig(String physicalNamingConfig) { this.physicalNamingConfig = physicalNamingConfig; }
}