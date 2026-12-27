// Systems vocabulary constants (ADR-0070): the subtypes and attribute keys the systems model rules
// read. The type names live in Shared/BaseTypes.cs beside every other base type. Mirrors
// server/typescript/packages/metadata/src/core/systems/systems-constants.ts.

namespace MetaObjects.Core.Systems;

public static class SystemsConstants
{
    public const string SYSTEM_SUBTYPE_SOFTWARE = "software";

    public const string APP_SUBTYPE_SERVICE = "service";
    public const string APP_SUBTYPE_CLIENT = "client";
    public const string APP_SUBTYPE_JOB = "job";

    public const string ROLE_SUBTYPE_SERVICE = "service";
    public const string ROLE_SUBTYPE_TOKEN = "token";

    public const string GRANT_SUBTYPE_RDB = "rdb";
    public const string GRANT_SUBTYPE_OBJECT_STORE = "objectStore";
    public const string GRANT_SUBTYPE_QUEUE = "queue";
    public const string GRANT_SUBTYPE_STREAM = "stream";
    public const string GRANT_SUBTYPE_API = "api";

    /// <summary>The role an app runs as.</summary>
    public const string APP_ATTR_RUNS_AS = "runsAs";
    /// <summary>The APIs an app serves.</summary>
    public const string APP_ATTR_PROVIDES = "provides";
    /// <summary>A job's five-field cron line, in the zone of @timeZone (UTC when absent).</summary>
    public const string APP_ATTR_SCHEDULE = "schedule";
    /// <summary>The IANA time zone a job's @schedule is read in; absent means UTC.</summary>
    public const string APP_ATTR_TIME_ZONE = "timeZone";
    /// <summary>The queues of the job's own system whose messages start it.</summary>
    public const string APP_ATTR_ON_MESSAGES = "onMessages";
    /// <summary>The events whose arrival starts the job.</summary>
    public const string APP_ATTR_ON_EVENTS = "onEvents";
    /// <summary>The object stores of the job's own system whose new files start it.</summary>
    public const string APP_ATTR_ON_FILES = "onFiles";
    /// <summary>The object a job reads to write its exports.</summary>
    public const string APP_ATTR_EXTRACTS = "extracts";

    /// <summary>The eventing or batch APIs a resource carries.</summary>
    public const string RESOURCE_ATTR_CARRIES = "carries";

    /// <summary>The groups a role belongs to.</summary>
    public const string ROLE_ATTR_MEMBER_OF = "memberOf";
    /// <summary>The declared credential a role presents.</summary>
    public const string ROLE_ATTR_CREDENTIAL = "credential";
    /// <summary>Who was handed a token: an organization or a system.</summary>
    public const string ROLE_ATTR_HELD_BY = "heldBy";
    /// <summary>The role.token nodes of other systems this service role presents.</summary>
    public const string ROLE_ATTR_HOLDS = "holds";

    public const string GRANT_ATTR_RESOURCE = "resource";
    public const string GRANT_ATTR_ACCESS = "access";
    public const string GRANT_ACCESS_OWNER = "owner";
    public const string GRANT_ACCESS_READ = "read";
    public const string GRANT_ACCESS_READ_WRITE = "readWrite";
    public const string GRANT_ACCESS_MANAGE = "manage";
    public const string GRANT_ACCESS_CONSUME = "consume";
    public const string GRANT_ATTR_SCHEMA = "schema";
    public const string GRANT_ATTR_MAINTAIN = "maintain";
    public const string GRANT_ATTR_API = "api";
    public const string GRANT_ATTR_OPERATIONS = "operations";
    public const string GRANT_ATTR_CREDENTIAL = "credential";
}
