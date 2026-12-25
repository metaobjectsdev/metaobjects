/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.config;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;

/**
 * The project's {@code api} block in {@code .metaobjects/config.json}: how a generated REST
 * surface treats list paging, undeclared body keys, and derived CRUD route guards.
 *
 * <p>{@code api.pagination} is {@code {"defaultLimit": n, "maxLimit": m}} (both positive
 * integers, {@code defaultLimit <= maxLimit}); a list route with no {@code limit} returns
 * {@code defaultLimit} rows and a {@code limit} above {@code maxLimit} is answered with
 * {@code 400 {"error": "limit_too_large", "maxLimit": m}}. Absent, a list route defaults to
 * {@link #DEFAULT_PAGE_LIMIT} (50) rows and enforces {@link #DEFAULT_MAX_PAGE_LIMIT} (1000)
 * ({@link #hasPagination()} is false, {@link #pagination()} is {@code null}).</p>
 *
 * <p>{@code api.unknownFields} is {@code "reject"} (the default) or {@code "drop"}: what a
 * generated create, PUT or PATCH does with a body key the entity does not declare.</p>
 *
 * <p>{@code api.guard} is {@code "required"} or {@code "open"} (ADR-0066 Amendment 1). Under
 * {@code "required"}, every derived CRUD route asks the package's {@code <Stem>Policy} and
 * resolves the caller via {@code Actors}; absent keeps {@code "open"} behaviour and triggers
 * the {@code WARN_ROUTES_UNGUARDED} advisory in {@code verify}.</p>
 *
 * <p>{@code api.rowCheck} is {@code "on"} or {@code "off"} (the default, ADR-0073): whether the policy
 * is asked again with the loaded row. It needs {@code guard: "required"}. This port does not generate
 * the check, so while it is on the generators that read and write rows refuse to run.</p>
 *
 * <p>Read a tree's setting with {@link #of(MetaData)}; the same value is on
 * {@code MetaRoot#getApiSettings()}.</p>
 */
public record ApiSettings(Pagination pagination, UnknownFields unknownFields, Guard guard, boolean rowCheck) {

    /** The page size of a generated list route. */
    public record Pagination(long defaultLimit, long maxLimit) {}

    /** What a body key the entity does not declare does. */
    public enum UnknownFields {
        /** Refuse with {@code 400 {"error": "unknown_fields", "fields": [...]}}. The default. */
        REJECT("reject"),
        /** Ignore the key silently. */
        DROP("drop");

        private final String wireName;

        UnknownFields(String wireName) { this.wireName = wireName; }

        /** The value as spelled in {@code .metaobjects/config.json}. */
        public String wireName() { return wireName; }
    }

    /** Whether generated CRUD routes ask the package's policy and actor resolver (ADR-0066 Amendment 1). */
    public enum Guard {
        /** Every derived CRUD route is a permission point; the controller injects policy and actors. */
        REQUIRED("required"),
        /** Derived CRUD routes stay unguarded, with no {@code WARN_ROUTES_UNGUARDED} advisory. */
        OPEN("open");

        private final String wireName;

        Guard(String wireName) { this.wireName = wireName; }

        /** The value as spelled in {@code .metaobjects/config.json}. */
        public String wireName() { return wireName; }
    }

    /** The rows a list with no {@code limit} answers when {@code api.pagination} is absent. */
    public static final long DEFAULT_PAGE_LIMIT = 50L;

    /** The largest {@code limit} a list accepts when {@code api.pagination} is absent. */
    public static final long DEFAULT_MAX_PAGE_LIMIT = 1000L;

    /** No pagination, {@code reject}, no {@code guard}: what a tree loaded with no project carries. */
    public static final ApiSettings DEFAULT = new ApiSettings(null, UnknownFields.REJECT, null, false);

    public ApiSettings(Pagination pagination, UnknownFields unknownFields) {
        this(pagination, unknownFields, null, false);
    }

    public ApiSettings(Pagination pagination, UnknownFields unknownFields, Guard guard) {
        this(pagination, unknownFields, guard, false);
    }

    public ApiSettings {
        if (unknownFields == null) unknownFields = UnknownFields.REJECT;
    }

    /** True when the project set {@code api.pagination}. */
    public boolean hasPagination() {
        return pagination != null;
    }

    /** True when an undeclared body key is refused (the default). */
    public boolean rejectsUnknownFields() {
        return unknownFields == UnknownFields.REJECT;
    }

    /** True when the project explicitly set {@code api.guard} ({@code "required"} or {@code "open"}). */
    public boolean hasGuard() {
        return guard != null;
    }

    /** True when {@code api.guard} is {@code "required"}. */
    public boolean isGuardRequired() {
        return guard == Guard.REQUIRED;
    }

    /** The {@code unknownFields} value spelled {@code raw}, or {@code null} when it names none. */
    public static UnknownFields unknownFieldsOf(String raw) {
        for (UnknownFields u : UnknownFields.values()) if (u.wireName.equals(raw)) return u;
        return null;
    }

    /** The {@code guard} value spelled {@code raw}, or {@code null} when it names none. */
    public static Guard guardOf(String raw) {
        for (Guard g : Guard.values()) if (g.wireName.equals(raw)) return g;
        return null;
    }

    /** The setting the tree {@code node} belongs to: what its root carries, else {@link #DEFAULT}. */
    public static ApiSettings of(MetaData node) {
        for (MetaData n = node; n != null; n = n.getParent()) {
            if (n instanceof MetaRoot root) return root.getApiSettings();
        }
        return DEFAULT;
    }
}
