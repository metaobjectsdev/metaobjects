"""Systems vocabulary constants (ADR-0070): the subtypes and attribute keys the systems model
rules read. The type names live in ``shared/base_types.py`` beside every other base type.
Mirrors ``server/typescript/packages/metadata/src/core/systems/systems-constants.ts``."""
from __future__ import annotations

SYSTEM_SUBTYPE_SOFTWARE = "software"

APP_SUBTYPE_SERVICE = "service"
APP_SUBTYPE_CLIENT = "client"
APP_SUBTYPE_JOB = "job"

ROLE_SUBTYPE_SERVICE = "service"
ROLE_SUBTYPE_TOKEN = "token"

GRANT_SUBTYPE_RDB = "rdb"
GRANT_SUBTYPE_OBJECT_STORE = "objectStore"
GRANT_SUBTYPE_QUEUE = "queue"
GRANT_SUBTYPE_STREAM = "stream"
GRANT_SUBTYPE_API = "api"

#: The role an app runs as.
APP_ATTR_RUNS_AS = "runsAs"
#: The APIs an app serves.
APP_ATTR_PROVIDES = "provides"
#: A job's five-field cron line, in the zone of ``@timeZone`` (UTC when absent).
APP_ATTR_SCHEDULE = "schedule"
#: The IANA time zone a job's ``@schedule`` is read in; absent means UTC.
APP_ATTR_TIME_ZONE = "timeZone"
#: The queues of the job's own system whose messages start it.
APP_ATTR_ON_MESSAGES = "onMessages"
#: The events whose arrival starts the job.
APP_ATTR_ON_EVENTS = "onEvents"
#: The object stores of the job's own system whose new files start it.
APP_ATTR_ON_FILES = "onFiles"
#: The object a job reads to write its exports.
APP_ATTR_EXTRACTS = "extracts"

#: The eventing or batch APIs a resource carries.
RESOURCE_ATTR_CARRIES = "carries"

#: The groups a role belongs to.
ROLE_ATTR_MEMBER_OF = "memberOf"
#: The declared credential a role presents.
ROLE_ATTR_CREDENTIAL = "credential"
#: Who was handed a token: an organization or a system.
ROLE_ATTR_HELD_BY = "heldBy"
#: The role.token nodes of other systems this service role presents.
ROLE_ATTR_HOLDS = "holds"

GRANT_ATTR_RESOURCE = "resource"
GRANT_ATTR_ACCESS = "access"
GRANT_ACCESS_OWNER = "owner"
GRANT_ACCESS_READ = "read"
GRANT_ACCESS_READ_WRITE = "readWrite"
GRANT_ACCESS_MANAGE = "manage"
GRANT_ACCESS_CONSUME = "consume"
GRANT_ATTR_SCHEMA = "schema"
GRANT_ATTR_MAINTAIN = "maintain"
GRANT_ATTR_API = "api"
GRANT_ATTR_OPERATIONS = "operations"
GRANT_ATTR_CREDENTIAL = "credential"
