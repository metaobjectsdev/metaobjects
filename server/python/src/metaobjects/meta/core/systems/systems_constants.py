"""Systems vocabulary constants (ADR-0070): the subtypes and attribute keys the systems model
rules read. The type names live in ``shared/base_types.py`` beside every other base type.
Mirrors ``server/typescript/packages/metadata/src/core/systems/systems-constants.ts``."""
from __future__ import annotations

APP_SUBTYPE_SERVICE = "service"
APP_SUBTYPE_CLIENT = "client"
APP_SUBTYPE_JOB = "job"

GRANT_SUBTYPE_RDB = "rdb"
GRANT_SUBTYPE_API = "api"

#: The role an app runs as.
APP_ATTR_RUNS_AS = "runsAs"
#: The APIs an app serves.
APP_ATTR_PROVIDES = "provides"
#: A job's five-field cron line, in UTC.
APP_ATTR_SCHEDULE = "schedule"
#: The object a job reads to write its exports.
APP_ATTR_EXTRACTS = "extracts"

#: The eventing or batch APIs a resource carries.
RESOURCE_ATTR_CARRIES = "carries"

#: The groups a role belongs to.
ROLE_ATTR_MEMBER_OF = "memberOf"
#: The declared credential a role presents.
ROLE_ATTR_CREDENTIAL = "credential"

GRANT_ATTR_RESOURCE = "resource"
GRANT_ATTR_ACCESS = "access"
GRANT_ACCESS_OWNER = "owner"
GRANT_ATTR_SCHEMA = "schema"
GRANT_ATTR_MAINTAIN = "maintain"
GRANT_ATTR_API = "api"
GRANT_ATTR_OPERATIONS = "operations"
GRANT_ATTR_CREDENTIAL = "credential"
