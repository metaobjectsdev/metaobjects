package com.metaobjects.integration.api;

import java.util.List;
import java.util.Map;

/**
 * Typed records mirroring the YAML shape under
 * {@code fixtures/api-contract-conformance/scenarios/}. See the corpus
 * README for the supported {@code expect.body.*} vocabulary; we model it as
 * a permissive {@code Map} so this code stays decoupled from whichever
 * subset of assertion keys a given scenario happens to use.
 *
 * <p>Mirror of {@code ApiContractScenarios.kt} in
 * {@code integration-tests-kotlin}.</p>
 */
final class ApiContractScenarios {
    private ApiContractScenarios() {}

    /** A single HTTP request inside a scenario. */
    record ApiRequest(
        String id,
        String method,                  // GET | POST | PATCH | PUT | DELETE
        String path,                    // includes the query string
        Object body,                    // JSON-shaped (Map | List | scalar) or null
        int expectStatus,
        Map<String, Object> expectBody, // nullable
        Map<String, String> headers,    // request headers; empty when none
        Map<String, Object> expectHeaders, // lower-cased name -> exact value, null = absent; empty when none
        Map<String, String> capture     // response key -> variable name for {{var}} substitution; empty when none
    ) {
        ApiRequest(String id, String method, String path, Object body, int expectStatus,
                   Map<String, Object> expectBody) {
            this(id, method, path, body, expectStatus, expectBody, Map.of(), Map.of(), Map.of());
        }
        ApiRequest(String id, String method, String path, Object body, int expectStatus,
                   Map<String, Object> expectBody, Map<String, String> headers, Map<String, Object> expectHeaders) {
            this(id, method, path, body, expectStatus, expectBody, headers, expectHeaders, Map.of());
        }
    }

    /** A body to send as these exact characters ({@code rawBody}), well-formed JSON or not. */
    record RawBody(String text) {}

    /** A scenario file (one {@code .yaml} under {@code scenarios/}). */
    record ApiScenario(
        String name,
        String description,
        String sourcePath,
        boolean truncate,               // true when setup.truncate is set
        List<String> engines,           // exact engine list when present; null = every engine the lane has
        List<ApiRequest> requests
    ) {}
}
