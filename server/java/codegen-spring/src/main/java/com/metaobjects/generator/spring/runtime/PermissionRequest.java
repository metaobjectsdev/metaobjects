package com.metaobjects.generator.spring.runtime;

/**
 * One permission point a declared operation asks the project's policy about (ADR-0066 §1): the
 * permission, the actor, the key of the addressed row (keyed operations) and the validated input.
 *
 * <p>A record the generated service builds, never one the project builds: the JVM service layer
 * adds the loaded row here when it lands, and a policy written against this one keeps compiling.
 * Depends on the JDK only.</p>
 *
 * @param permission the permission name ({@code @permission}, else {@code <package>.<operation>})
 * @param actor      the actor, or {@code null} when the request carries none
 * @param key        the key of the addressed row, or {@code null}
 * @param input      the validated input, or {@code null}
 * @param <A>        the actor type
 */
public record PermissionRequest<A>(String permission, A actor, Object key, Object input) {
}
