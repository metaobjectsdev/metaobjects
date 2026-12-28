package com.metaobjects.spring;

import com.metaobjects.timers.TimersEndpoint;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.web.servlet.function.RequestPredicate;
import org.springframework.web.servlet.function.RequestPredicates;
import org.springframework.web.servlet.function.RouterFunction;
import org.springframework.web.servlet.function.RouterFunctions;
import org.springframework.web.servlet.function.ServerRequest;
import org.springframework.web.servlet.function.ServerResponse;

import java.util.List;
import java.util.Optional;
import java.util.function.UnaryOperator;

/**
 * Spring Web MVC mount for {@code GET <prefix>/timers} ({@code metaobjects::timers}).
 * When the secret env var named by {@code keyEnv} is unset or empty, returns an empty
 * {@link RouterFunction} so the address does not exist. When set, checks the Bearer key
 * in constant time inside the route predicate so a missing or wrong key falls through to
 * Spring's own 404 handler (identical to any unknown address).
 */
public final class TimersRoute {

    private static final RouterFunction<ServerResponse> EMPTY = request -> Optional.empty();

    private TimersRoute() {}

    public static RouterFunction<ServerResponse> route(String keyEnv) {
        return route(keyEnv, "", System::getenv, TimersEndpoint.Options.defaults());
    }

    public static RouterFunction<ServerResponse> route(String keyEnv, String prefix) {
        return route(keyEnv, prefix, System::getenv, TimersEndpoint.Options.defaults());
    }

    public static RouterFunction<ServerResponse> route(
            String keyEnv, String prefix, UnaryOperator<String> env, TimersEndpoint.Options opts) {
        TimersEndpoint.Guard guard = TimersEndpoint.createGuard(keyEnv, env);
        if (!guard.enabled()) return EMPTY;
        String path = (prefix == null ? "" : prefix) + TimersEndpoint.ROUTE_PATH;
        RequestPredicate match = RequestPredicates.GET(path)
            .and(req -> guard.verifyHeaders(req.headers().header("Authorization")));
        return RouterFunctions.route(match, req -> handle(req, guard, opts));
    }

    private static ServerResponse handle(ServerRequest req, TimersEndpoint.Guard guard, TimersEndpoint.Options opts) {
        List<String> auth = req.headers().header("Authorization");
        String accept = String.join(",", req.headers().header("Accept"));
        String rawQuery = req.servletRequest().getQueryString();
        TimersEndpoint.Outcome out = TimersEndpoint.evaluate(guard, auth, rawQuery, accept, opts);
        return ServerResponse.status(out.status())
            .header("Cache-Control", CacheControl.noStore().getHeaderValue())
            .contentType(MediaType.parseMediaType(out.contentType()))
            .body(out.body());
    }
}
