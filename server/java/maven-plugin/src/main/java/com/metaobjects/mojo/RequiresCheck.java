package com.metaobjects.mojo;

import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorRegistry;
import com.metaobjects.generator.GeneratorRequires;
import com.metaobjects.generator.kotlin.ConfiguredRequires;
import com.metaobjects.generator.kotlin.GeneratorInfo;
import com.metaobjects.generator.kotlin.GeneratorRegistryKt;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The {@code requires} check {@code mvn metaobjects:generate} makes before it runs a list.
 *
 * <p>A generator's output can reference another generator's output: a Spring controller names
 * {@code <Entity>FilterAllowlist}, {@code <Entity>Dto} and {@code <Entity>Repository}; a Kotlin
 * controller names the Exposed table, the allowlist and the relation queries. A pom that listed
 * the controller without them generated, exited 0, and failed in {@code javac} or
 * {@code kotlinc} on symbols nothing in the build explained. TypeScript, C# and Python print
 * {@code requires} in their catalog; the Maven plugin checked nothing.
 *
 * <p>A {@code <classname>} is matched to its registry entry by its class name, or, for an owned
 * copy {@code mvn metaobjects:eject} wrote, by its simple class name. A generator the registries
 * do not know (the adopter's own) has no requirements, and does not satisfy one. Requirements
 * are per port: a Kotlin controller is not satisfied by a Java DTO generator.
 *
 * <p>A generator that needs less under some args ({@link ConfiguredRequires}: spring-config with
 * {@code validatorEnabled=false} references no validator) is asked for its requirements after
 * its args are set, so the check follows the configuration rather than the default.
 *
 * <p>The check itself is {@link GeneratorRequires}, shared with the {@code cli} jar of
 * {@code codegen-spring}; this class supplies the Java and Kotlin registries the plugin runs.
 */
final class RequiresCheck {

    /** How the plugin names a generator list in a refusal. */
    private static final String LIST_NAME = "<generators>";

    private RequiresCheck() {
    }

    /** Every generator the plugin can run: the Java registry, then the Kotlin one. */
    private static GeneratorRequires known() {
        List<GeneratorRequires.Entry> out = new ArrayList<>();
        for (GeneratorRegistry.GeneratorInfo info : GeneratorRegistry.list().values()) {
            out.add(new GeneratorRequires.Entry("java", info.stableName(), info.classname(), info.requires()));
        }
        for (Map.Entry<String, GeneratorInfo> e : GeneratorRegistryKt.getGENERATOR_REGISTRY().entrySet()) {
            GeneratorInfo info = e.getValue();
            // The Kotlin registry holds a factory, not a class name; constructing one must not
            // throw (the registry's own contract).
            out.add(new GeneratorRequires.Entry("kotlin", info.getName(),
                    info.getFactory().invoke().getClass().getName(), info.getRequires()));
        }
        return new GeneratorRequires(out);
    }

    /** The registry id of {@code classname} ({@code <port>:<stable name>}, so an ejected copy
     *  keeps its generator's id), or {@code classname} itself for a generator of your own. */
    static String registryId(String classname) {
        return known().registryId(classname);
    }

    /** What the manifest's {@code generatedBy} calls {@code classname}: its registry stable name
     *  ({@code dto}), or its simple class name for a generator of your own. */
    static String generatorName(String classname) {
        return known().generatorName(classname);
    }

    /**
     * One line per declared generator whose requirements the same list does not declare, naming
     * everything missing (the requirements of a missing requirement included) and the class to
     * add; empty when every requirement is met. Each generator needs what its registry entry
     * says.
     *
     * @param classnames the {@code <classname>} of each {@code <generator>}, in declared order
     */
    static List<String> unmet(List<String> classnames) {
        return known().unmet(classnames, Map.of(), false, LIST_NAME);
    }

    /**
     * As {@link #unmet(List)} for the instances a run is about to execute, args set: a
     * {@link ConfiguredRequires} generator is asked what its configuration needs.
     */
    static List<String> unmetFor(List<Generator> generators) {
        return unmetFor(generators, false);
    }

    /**
     * As {@link #unmetFor(List)}, also enforcing ADR-0066 Amendment 1 when {@code guardRequired}
     * is true: under {@code api.guard: required}, {@code routes} references the package's
     * {@code <Stem>Policy} from {@code service}, so {@code routes} requires {@code service} in
     * the same run.
     */
    static List<String> unmetFor(List<Generator> generators, boolean guardRequired) {
        List<String> classnames = new ArrayList<>();
        Map<String, List<String>> configured = new LinkedHashMap<>();
        for (Generator g : generators) {
            String classname = g.getClass().getName();
            classnames.add(classname);
            if (g instanceof ConfiguredRequires c) configured.putIfAbsent(classname, c.configuredRequires());
        }
        return known().unmet(classnames, configured, guardRequired, LIST_NAME);
    }
}
