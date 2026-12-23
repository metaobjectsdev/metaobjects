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
package com.metaobjects.systems;

/**
 * Systems vocabulary constants (ADR-0070) the systems model rules read. Mirrors
 * {@code server/typescript/packages/metadata/src/core/systems/systems-constants.ts}; the type
 * names shared with the loader's own checks live on {@link SystemsNode}.
 */
public final class SystemsConstants {

    private SystemsConstants() {}

    public static final String TYPE_APP = "app";
    public static final String TYPE_ROLE = "role";

    public static final String APP_SUBTYPE_SERVICE = "service";
    public static final String APP_SUBTYPE_CLIENT = "client";
    public static final String APP_SUBTYPE_JOB = "job";

    public static final String GRANT_SUBTYPE_RDB = "rdb";
    public static final String GRANT_SUBTYPE_API = "api";

    /** The role an app runs as. */
    public static final String APP_ATTR_RUNS_AS = "runsAs";
    /** The APIs an app serves. */
    public static final String APP_ATTR_PROVIDES = "provides";
    /** A job's five-field cron line, in UTC. */
    public static final String APP_ATTR_SCHEDULE = "schedule";
    /** The object a job reads to write its exports. */
    public static final String APP_ATTR_EXTRACTS = "extracts";

    /** The eventing or batch APIs a resource carries. */
    public static final String RESOURCE_ATTR_CARRIES = "carries";

    /** The groups a role belongs to. */
    public static final String ROLE_ATTR_MEMBER_OF = "memberOf";
    /** The declared credential a role presents. */
    public static final String ROLE_ATTR_CREDENTIAL = "credential";

    public static final String GRANT_ATTR_RESOURCE = "resource";
    public static final String GRANT_ATTR_ACCESS = "access";
    public static final String GRANT_ACCESS_OWNER = "owner";
    public static final String GRANT_ATTR_SCHEMA = "schema";
    public static final String GRANT_ATTR_MAINTAIN = "maintain";
    public static final String GRANT_ATTR_API = "api";
    public static final String GRANT_ATTR_OPERATIONS = "operations";
    public static final String GRANT_ATTR_CREDENTIAL = "credential";

    /** The {@code resource} a source's data lives in ({@code source.rdb}, {@code source.document}, {@code source.search}). */
    public static final String SOURCE_ATTR_RESOURCE = "resource";
}
