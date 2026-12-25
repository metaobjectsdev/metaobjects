package com.metaobjects.generator;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The {@code requires} check a Java runner makes before it runs a list of generators, over the
 * generator registries the runner can see.
 *
 * <p>A generator's output can reference another generator's output: a Spring controller names
 * {@code <Entity>FilterAllowlist}, {@code <Entity>Dto} and {@code <Entity>Repository}. A list
 * naming the controller without them generates code that fails in {@code javac} on symbols
 * nothing in the build explains, so the runner refuses it first.</p>
 *
 * <p>A class name is matched to its registry entry by its class name, or, for an owned copy an
 * eject wrote, by its simple class name. A generator the registries do not know (the adopter's
 * own) has no requirements, and does not satisfy one. Requirements are per port: a Kotlin
 * controller is not satisfied by a Java DTO generator.</p>
 *
 * <p>{@code mvn metaobjects:generate} builds one over the Java and Kotlin registries; the
 * {@code cli} jar of {@code codegen-spring} over the Java one. The check itself lives here so
 * the two runners cannot drift apart.</p>
 */
public final class GeneratorRequires {

    /** One registered generator: its port, stable name, class name and what it requires. */
    public record Entry(String port, String stableName, String classname, List<String> requires) {
        String simpleName() {
            return simpleNameOf(classname);
        }
    }

    private final List<Entry> known;

    /** @param known every registered generator the runner can run, in registry order */
    public GeneratorRequires(List<Entry> known) {
        this.known = List.copyOf(known);
    }

    /** The part of {@code classname} after its last dot. */
    public static String simpleNameOf(String classname) {
        int dot = classname.lastIndexOf('.');
        return dot < 0 ? classname : classname.substring(dot + 1);
    }

    /** The registry id of {@code classname} ({@code <port>:<stable name>}, so an ejected copy
     *  keeps its generator's id), or {@code classname} itself for a generator of your own. */
    public String registryId(String classname) {
        Entry k = resolve(classname);
        return k != null ? k.port() + ":" + k.stableName() : classname;
    }

    /** What the manifest's {@code generatedBy} calls {@code classname}: its registry stable name
     *  ({@code dto}), or its simple class name for a generator of your own. */
    public String generatorName(String classname) {
        Entry k = resolve(classname);
        return k != null ? k.stableName() : simpleNameOf(classname);
    }

    /** The registry entry {@code classname} is, or {@code null}: by class name, then by simple name. */
    private Entry resolve(String classname) {
        for (Entry k : known) if (k.classname().equals(classname)) return k;
        String simple = simpleNameOf(classname);
        for (Entry k : known) if (k.simpleName().equals(simple)) return k;
        return null;
    }

    /**
     * One line per declared generator whose requirements the same list does not declare, naming
     * everything missing (the requirements of a missing requirement included) and the class to
     * add; empty when every requirement is met.
     *
     * @param classnames    the class name of each declared generator, in declared order
     * @param configured    what a generator whose requirements follow its args needs as
     *                      configured, by class name; any other generator needs what its
     *                      registry entry says
     * @param guardRequired ADR-0066 Amendment 1: under {@code api.guard: required},
     *                      {@code routes} also requires {@code service}
     * @param listName      how the runner names the list in its message ({@code <generators>})
     */
    public List<String> unmet(List<String> classnames, Map<String, List<String>> configured,
                              boolean guardRequired, String listName) {
        // One {@code port:stableName} index: membership and the "what class fixes this"
        // lookup read the same structure, so adding a port cannot leave one behind.
        // {@code putIfAbsent} keeps the first entry, as the name lookup did.
        Map<String, Entry> byKey = new LinkedHashMap<>();
        for (Entry k : known) byKey.putIfAbsent(k.port() + ":" + k.stableName(), k);
        Map<String, Entry> declared = new LinkedHashMap<>();
        Set<String> present = new LinkedHashSet<>();
        for (String classname : classnames) {
            Entry k = resolve(classname);
            if (k == null) continue;
            declared.putIfAbsent(classname, k);
            present.add(k.port() + ":" + k.stableName());
        }
        List<String> lines = new ArrayList<>();
        for (Map.Entry<String, Entry> d : declared.entrySet()) {
            Entry k = d.getValue();
            // Transitively through what is missing, so one refusal names every companion; a
            // declared requirement's own requirements are reported on its own line.
            List<String> missing = new ArrayList<>();
            Set<String> seen = new LinkedHashSet<>();
            List<String> todo = new ArrayList<>(configured.getOrDefault(d.getKey(), k.requires()));
            if (guardRequired && "routes".equals(k.stableName()) && !todo.contains("service")) {
                todo.add("service");
            }
            while (!todo.isEmpty()) {
                String r = todo.remove(0);
                String key = k.port() + ":" + r;
                if (present.contains(key) || !seen.add(key)) continue;
                Entry needed = byKey.get(key);
                missing.add("\"" + r + "\"" + (needed == null ? "" : " (" + needed.classname() + ")"));
                if (needed != null) todo.addAll(needed.requires());
            }
            if (!missing.isEmpty()) {
                lines.add(d.getKey() + " (\"" + k.stableName() + "\") needs " + String.join(", ", missing)
                        + " in the same " + listName + ": its output references what "
                        + (missing.size() == 1 ? "that generator writes, so without it" : "those generators write, so without them")
                        + " the generated code does not compile.");
            }
        }
        return lines;
    }
}
