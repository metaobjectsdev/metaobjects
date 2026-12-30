/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.api;

import java.util.List;
import java.util.regex.Pattern;

/** Names of the declared API surface vocabulary: {@code api.*}, {@code operation.*}, {@code binding.*} (ADR-0030, ADR-0066). */
public final class ApiConstants {

    private ApiConstants() {
    }

    public static final String TYPE_API = "api";
    public static final String TYPE_OPERATION = "operation";
    public static final String TYPE_BINDING = "binding";

    public static final String API_SUBTYPE_OPERATIONAL = "operational";
    public static final String OPERATION_SUBTYPE_COMMAND = "command";
    public static final String OPERATION_SUBTYPE_QUERY = "query";
    public static final String BINDING_SUBTYPE_REST = "rest";

    public static final String API_SUBTYPE_EVENTING = "eventing";
    public static final String API_SUBTYPE_BATCH = "batch";
    public static final String OPERATION_SUBTYPE_EVENT = "event";
    public static final String OPERATION_SUBTYPE_EXPORT = "export";
    public static final String OPERATION_SUBTYPE_IMPORT = "import";
    public static final String BINDING_SUBTYPE_MESSAGING = "messaging";
    public static final String BINDING_SUBTYPE_FILE = "file";

    public static final String ATTR_KEY = "key";
    public static final String ATTR_FREQUENCY = "frequency";
    public static final String ATTR_AVAILABLE_BY = "availableBy";
    public static final String ATTR_PROTOCOL = "protocol";
    public static final String ATTR_TRANSPORT = "transport";
    public static final String ATTR_FILE_NAME = "fileName";
    public static final String ATTR_FORMAT = "format";
    public static final String ATTR_COMPRESSION = "compression";
    public static final String ATTR_COMPLETION = "completion";
    public static final String ATTR_ENCRYPTION = "encryption";

    /** How often an export or import file appears; the order is the order a message names them. */
    public static final List<String> FREQUENCIES = List.of("hourly", "daily", "weekly", "monthly");

    /** What an export's {@code @availableBy} looks like for each frequency (UTC). */
    public static final java.util.Map<String, Pattern> AVAILABLE_BY_PATTERNS = java.util.Map.of(
        "hourly", Pattern.compile("^:[0-5][0-9]$"),
        "daily", Pattern.compile("^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"),
        "weekly", Pattern.compile("^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:[01][0-9]|2[0-3]):[0-5][0-9]$"),
        "monthly", Pattern.compile("^(?:[1-9]|1[0-9]|2[0-8]) (?:[01][0-9]|2[0-3]):[0-5][0-9]$"));

    /** One well-formed {@code @availableBy} per frequency, for a message. */
    public static final java.util.Map<String, String> AVAILABLE_BY_EXAMPLES = java.util.Map.of(
        "hourly", ":15", "daily", "03:00", "weekly", "Mon 06:00", "monthly", "1 06:00");

    /** The placeholders a {@code binding.file @fileName} may hold. */
    public static final List<String> FILE_NAME_PLACEHOLDERS = List.of("date", "timestamp");

    public static final String ATTR_INPUT_REF = "inputRef";
    public static final String ATTR_OUTPUT_REF = "outputRef";
    public static final String ATTR_OBJECT_REF = "objectRef";
    public static final String ATTR_PERMISSION = "permission";
    public static final String ATTR_PUBLIC = "public";
    public static final String ATTR_TRANSITIONS = "transitions";
    public static final String ATTR_ERRORS = "errors";
    public static final String ATTR_MANY = "many";
    public static final String ATTR_METHOD = "method";
    public static final String ATTR_PATH = "path";

    /** The HTTP methods a {@code binding.rest @method} may name. */
    public static final List<String> BINDING_METHODS = List.of("GET", "POST", "PUT", "PATCH", "DELETE");

    /** The derived CRUD verbs a transition or operation may not be named. */
    public static final List<String> RESERVED_OPERATION_NAMES = List.of("create", "get", "list", "update", "delete");

    /** The reserved codes the enforcing service shell answers on its own (ADR-0066 §6): the head of {@link #RESERVED_ERROR_CODES}. */
    public static final List<String> SHELL_ERROR_CODES = List.of(
        "not_found", "forbidden", "invalid_transition", "transition_condition_failed", "state_managed");

    /** Wire error codes the route answers itself, so an operation's {@code @errors} may not declare them (O5); the order appears in a message. */
    public static final List<String> RESERVED_ERROR_CODES = List.of(
        "not_found", "forbidden", "invalid_transition", "transition_condition_failed", "state_managed",
        "validation", "invalid_json", "invalid_id", "method_not_allowed", "constraint_violation", "internal");

    /**
     * A declared {@code @permission}: a dotted identifier path ({@code purchasing.approve}). A
     * package prefix may use {@code ::}, so a derived name can be declared as it is. Match with
     * {@code matches()}, which anchors the whole string.
     */
    public static final Pattern PERMISSION_NAME_PATTERN = Pattern.compile(
        "[A-Za-z_][A-Za-z0-9_]*(?:(?:\\.|::)[A-Za-z_][A-Za-z0-9_]*)*");

    /** A business error code: lower snake case. */
    public static final Pattern BUSINESS_ERROR_CODE_PATTERN = Pattern.compile("^[a-z][a-z0-9]*(_[a-z0-9]+)*$");
}
