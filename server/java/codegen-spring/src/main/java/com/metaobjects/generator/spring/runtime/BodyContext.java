package com.metaobjects.generator.spring.runtime;

import java.util.Map;
import java.util.Set;

/**
 * What a declared operation's hand-written body is given beside its input (ADR-0066 §1): the
 * actor, the key of the row a keyed operation addresses, and the way to refuse.
 *
 * <p>A class, not an interface the project implements: the JVM service layer (a row loaded under
 * a lock, the transaction) adds accessors here when it lands, and a body written against this one
 * keeps compiling. Depends on the JDK only ({@code mvn metaobjects:eject} hands it over as plain
 * source).</p>
 *
 * @param <A> the actor type the project resolves from a request
 */
public class BodyContext<A> {

    private final A actor;
    private final Object key;
    private final Set<String> errors;

    /**
     * @param actor  the actor, or {@code null} when the request carries none
     * @param key    the key of the addressed row (keyed operations), else {@code null}
     * @param errors the business errors the operation declares ({@code @errors})
     */
    public BodyContext(A actor, Object key, Set<String> errors) {
        this.actor = actor;
        this.key = key;
        this.errors = Set.copyOf(errors);
    }

    /** The actor, or {@code null} when the request carries none. */
    public A actor() {
        return actor;
    }

    /** The key of the row a keyed operation addresses, as its path gave it; {@code null} otherwise. */
    @SuppressWarnings("unchecked")
    public <K> K key() {
        return (K) key;
    }

    /**
     * Refuse with one of the operation's declared {@code @errors}: answers {@code 409 {"error":
     * code}}. Never returns; typed so a body can write {@code return ctx.refuse("...")}.
     *
     * @throws IllegalArgumentException when {@code code} is not one the operation declares
     */
    public <T> T refuse(String code) {
        return refuse(code, Map.of());
    }

    /** {@link #refuse(String)} with details, which the answer carries beside {@code error}. */
    public <T> T refuse(String code, Map<String, Object> details) {
        if (!errors.contains(code)) {
            throw new IllegalArgumentException("refuse(\"" + code + "\"): the operation declares no such error; "
                + (errors.isEmpty() ? "it declares none" : "it declares " + new java.util.TreeSet<>(errors))
                + " (add it to @errors)");
        }
        if (details.containsKey("error")) {
            throw new IllegalArgumentException("refuse(\"" + code + "\"): a detail may not be named \"error\"");
        }
        throw ServiceRefusal.business(code, details);
    }

    /**
     * Answer {@code 404 {"error": "not_found"}}: the key names no row. A keyed body reads its own
     * row until the JVM service layer loads it; never returns.
     */
    public <T> T notFound() {
        throw ServiceRefusal.notFound();
    }
}
