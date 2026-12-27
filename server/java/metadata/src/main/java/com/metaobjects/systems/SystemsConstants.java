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

    public static final String SYSTEM_SUBTYPE_SOFTWARE = "software";

    public static final String APP_SUBTYPE_SERVICE = "service";
    public static final String APP_SUBTYPE_CLIENT = "client";
    public static final String APP_SUBTYPE_JOB = "job";

    public static final String ROLE_SUBTYPE_SERVICE = "service";
    public static final String ROLE_SUBTYPE_TOKEN = "token";

    public static final String GRANT_SUBTYPE_RDB = "rdb";
    public static final String GRANT_SUBTYPE_OBJECT_STORE = "objectStore";
    public static final String GRANT_SUBTYPE_QUEUE = "queue";
    public static final String GRANT_SUBTYPE_STREAM = "stream";
    public static final String GRANT_SUBTYPE_API = "api";

    /** The role an app runs as. */
    public static final String APP_ATTR_RUNS_AS = "runsAs";
    /** The APIs an app serves. */
    public static final String APP_ATTR_PROVIDES = "provides";
    /** A job's five-field cron line, in the zone of {@code @timeZone} (UTC when absent). */
    public static final String APP_ATTR_SCHEDULE = "schedule";
    /** The IANA time zone a job's {@code @schedule} is read in; absent means UTC. */
    public static final String APP_ATTR_TIME_ZONE = "timeZone";
    /** The queues of the job's own system whose messages start it. */
    public static final String APP_ATTR_ON_MESSAGES = "onMessages";
    /** The events whose arrival starts the job. */
    public static final String APP_ATTR_ON_EVENTS = "onEvents";
    /** The object stores of the job's own system whose new files start it. */
    public static final String APP_ATTR_ON_FILES = "onFiles";
    /** The object a job reads to write its exports. */
    public static final String APP_ATTR_EXTRACTS = "extracts";

    /** The eventing or batch APIs a resource carries. */
    public static final String RESOURCE_ATTR_CARRIES = "carries";

    /** The groups a role belongs to. */
    public static final String ROLE_ATTR_MEMBER_OF = "memberOf";
    /** The declared credential a role presents. */
    public static final String ROLE_ATTR_CREDENTIAL = "credential";
    /** Who was handed a token: an organization or a system. */
    public static final String ROLE_ATTR_HELD_BY = "heldBy";
    /** The role.token nodes of other systems this service role presents. */
    public static final String ROLE_ATTR_HOLDS = "holds";

    public static final String GRANT_ATTR_RESOURCE = "resource";
    public static final String GRANT_ATTR_ACCESS = "access";
    public static final String GRANT_ACCESS_OWNER = "owner";
    public static final String GRANT_ACCESS_READ = "read";
    public static final String GRANT_ACCESS_READ_WRITE = "readWrite";
    public static final String GRANT_ACCESS_MANAGE = "manage";
    public static final String GRANT_ACCESS_CONSUME = "consume";
    public static final String GRANT_ATTR_SCHEMA = "schema";
    public static final String GRANT_ATTR_MAINTAIN = "maintain";
    public static final String GRANT_ATTR_API = "api";
    public static final String GRANT_ATTR_OPERATIONS = "operations";
    public static final String GRANT_ATTR_CREDENTIAL = "credential";

    /** The {@code resource} a source's data lives in ({@code source.rdb}, {@code source.document}, {@code source.search}). */
    public static final String SOURCE_ATTR_RESOURCE = "resource";
}
