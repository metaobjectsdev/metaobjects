package com.metaobjects.generator.spring.runtime;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * A permission point or declared operation refused: the status and the body the generated routes
 * answer with ({@code 401 {"error": "unauthenticated"}}, {@code 403 {"error": "forbidden"}},
 * {@code 404 {"error": "not_found"}}, or {@code 409 {"error": <code>, ...details}} for one of the
 * operation's {@code @errors}, ADR-0066 §6 and Amendment 1).
 *
 * <p>Thrown by the generated service, guarded controllers, and {@link BodyContext}; the generated
 * routes map it in an {@code @ExceptionHandler}. Depends on the JDK only ({@code mvn
 * metaobjects:eject} hands it over as plain source).</p>
 */
public class ServiceRefusal extends RuntimeException {

    /** The {@code error} of a refused permission point when no actor is present (401). */
    public static final String UNAUTHENTICATED = "unauthenticated";
    /** The {@code error} of a refused permission point when an actor is present (403). */
    public static final String FORBIDDEN = "forbidden";
    /** The {@code error} of a key that names no row. */
    public static final String NOT_FOUND = "not_found";

    private final int status;
    private final Map<String, Object> body;

    public ServiceRefusal(int status, Map<String, Object> body) {
        super(String.valueOf(body.get("error")), null, false, false);
        this.status = status;
        this.body = java.util.Collections.unmodifiableMap(new LinkedHashMap<>(body));
    }

    /** The HTTP status the refusal answers. */
    public int status() {
        return status;
    }

    /** The body the refusal answers: {@code error} first, then any details. */
    public Map<String, Object> body() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("error", body.get("error"));
        for (Map.Entry<String, Object> e : body.entrySet()) {
            if (!"error".equals(e.getKey())) out.put(e.getKey(), e.getValue());
        }
        return out;
    }

    /** 401: the policy refused the permission point and no actor is present. */
    public static ServiceRefusal unauthenticated() {
        return new ServiceRefusal(401, Map.of("error", UNAUTHENTICATED));
    }

    /** 403: the policy refused the permission point. */
    public static ServiceRefusal forbidden() {
        return new ServiceRefusal(403, Map.of("error", FORBIDDEN));
    }

    /** 404: the key names no row. */
    public static ServiceRefusal notFound() {
        return new ServiceRefusal(404, Map.of("error", NOT_FOUND));
    }

    /** 409: a business refusal with {@code code} and its details. */
    public static ServiceRefusal business(String code, Map<String, Object> details) {
        Map<String, Object> out = new LinkedHashMap<>(details);
        out.put("error", code);
        return new ServiceRefusal(409, out);
    }
}
