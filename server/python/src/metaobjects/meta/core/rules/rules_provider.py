"""rules_provider — the business-rules pack (cross-port ``metaobjects-rules``).

ADR-0030 / ADR-0066, experimental: the declared API surface (api / operation /
binding) and the lifecycle moves of a field.enum (transition). It is its OWN
provider so a project can leave it out; it is in the default bundle
(``core_providers``), so every existing model loads unchanged.

The pack owns its types AND the child rules that admit them on types core owns
(``metadata.root`` holds an ``api``; ``field.enum`` holds a ``transition``): both ride
in ``api.json`` / ``transition.json`` ``extends`` and are applied below. Compose the
pack out and the types are unknown; nothing of it is left behind in core. Attr scoping
is per-subtype exactly as those files declare it; the cross-node rules live in
loader/validate_rules.py. Mirrors the TS ``rulesProvider``.
"""
from __future__ import annotations

from ....provider import Provider
from ....registry import AttrSchema, ChildRule, TypeDefinition, TypeRegistry
from ....shared.base_types import (
    SUBTYPE_BASE,
    TYPE_API,
    TYPE_BINDING,
    TYPE_OPERATION,
    TYPE_TRANSITION,
)
from ..attr.attr_constants import (
    ATTR_SUBTYPE_BOOLEAN,
    ATTR_SUBTYPE_EXPRESSION,
    ATTR_SUBTYPE_STRING,
)
from ...provider_extends import register_extends
from ..api.api_constants import (
    API_SUBTYPE_BATCH,
    API_SUBTYPE_EVENTING,
    API_SUBTYPE_OPERATIONAL,
    BINDING_ATTR_COMPLETION,
    BINDING_ATTR_COMPRESSION,
    BINDING_ATTR_ENCRYPTION,
    BINDING_ATTR_FILE_NAME,
    BINDING_ATTR_FORMAT,
    BINDING_ATTR_METHOD,
    BINDING_ATTR_PATH,
    BINDING_ATTR_PROTOCOL,
    BINDING_ATTR_TRANSPORT,
    BINDING_SUBTYPE_FILE,
    BINDING_SUBTYPE_MESSAGING,
    BINDING_SUBTYPE_REST,
    FILE_COMPLETIONS,
    FILE_COMPRESSIONS,
    FILE_ENCRYPTIONS,
    FILE_FORMATS,
    FILE_TRANSPORTS,
    FREQUENCIES,
    HTTP_METHODS,
    MESSAGING_PROTOCOLS,
    OPERATION_ATTR_AVAILABLE_BY,
    OPERATION_ATTR_FREQUENCY,
    OPERATION_ATTR_KEY,
    OPERATION_SUBTYPE_EVENT,
    OPERATION_SUBTYPE_EXPORT,
    OPERATION_SUBTYPE_IMPORT,
    OPERATION_ATTR_ERRORS,
    OPERATION_ATTR_INPUT_REF,
    OPERATION_ATTR_MANY,
    OPERATION_ATTR_OBJECT_REF,
    OPERATION_ATTR_OUTPUT_REF,
    OPERATION_ATTR_PERMISSION,
    OPERATION_ATTR_PUBLIC,
    OPERATION_ATTR_TRANSITIONS,
    OPERATION_SUBTYPE_COMMAND,
    OPERATION_SUBTYPE_QUERY,
)
from ..api.meta_api import MetaApi, MetaBinding, MetaOperation
from ..transition.meta_transition import MetaTransition
from ..transition.transition_constants import (
    TRANSITION_ATTR_CONDITION,
    TRANSITION_ATTR_FROM,
    TRANSITION_ATTR_PERMISSION,
    TRANSITION_ATTR_PUBLIC,
    TRANSITION_ATTR_TO,
    TRANSITION_SUBTYPE_ACTION,
)

rules_provider = Provider("metaobjects-rules", dependencies=("metaobjects-core-types",))

_OPERATION_COMMON_ATTRS = [
    AttrSchema(name=OPERATION_ATTR_INPUT_REF, value_type=ATTR_SUBTYPE_STRING, required=False),
    AttrSchema(name=OPERATION_ATTR_OUTPUT_REF, value_type=ATTR_SUBTYPE_STRING, required=False),
    AttrSchema(name=OPERATION_ATTR_OBJECT_REF, value_type=ATTR_SUBTYPE_STRING, required=False),
    AttrSchema(name=OPERATION_ATTR_PERMISSION, value_type=ATTR_SUBTYPE_STRING, required=False),
    AttrSchema(name=OPERATION_ATTR_PUBLIC, value_type=ATTR_SUBTYPE_BOOLEAN, required=False),
]
# The registry anchors: not authorable, they carry what every subtype of the type shares.
rules_provider.add(TypeDefinition(type=TYPE_API, sub_type=SUBTYPE_BASE, factory=MetaApi))
rules_provider.add(
    TypeDefinition(
        type=TYPE_OPERATION,
        sub_type=SUBTYPE_BASE,
        factory=MetaOperation,
    )
)
rules_provider.add(TypeDefinition(type=TYPE_BINDING, sub_type=SUBTYPE_BASE, factory=MetaBinding))
rules_provider.add(
    TypeDefinition(
        type=TYPE_TRANSITION,
        sub_type=SUBTYPE_BASE,
        factory=MetaTransition,
        attrs=[
            AttrSchema(name=TRANSITION_ATTR_PERMISSION, value_type=ATTR_SUBTYPE_STRING, required=False),
            AttrSchema(name=TRANSITION_ATTR_PUBLIC, value_type=ATTR_SUBTYPE_BOOLEAN, required=False),
        ],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_API,
        sub_type=API_SUBTYPE_OPERATIONAL,
        factory=MetaApi,
        child_rules=[
            ChildRule(TYPE_OPERATION, OPERATION_SUBTYPE_COMMAND),
            ChildRule(TYPE_OPERATION, OPERATION_SUBTYPE_QUERY),
        ],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_API,
        sub_type=API_SUBTYPE_EVENTING,
        factory=MetaApi,
        child_rules=[ChildRule(TYPE_OPERATION, OPERATION_SUBTYPE_EVENT)],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_API,
        sub_type=API_SUBTYPE_BATCH,
        factory=MetaApi,
        child_rules=[
            ChildRule(TYPE_OPERATION, OPERATION_SUBTYPE_EXPORT),
            ChildRule(TYPE_OPERATION, OPERATION_SUBTYPE_IMPORT),
        ],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_OPERATION,
        sub_type=OPERATION_SUBTYPE_COMMAND,
        factory=MetaOperation,
        attrs=[
            *_OPERATION_COMMON_ATTRS,
            AttrSchema(name=OPERATION_ATTR_TRANSITIONS, value_type=ATTR_SUBTYPE_STRING, required=False, is_array=True),
            AttrSchema(name=OPERATION_ATTR_ERRORS, value_type=ATTR_SUBTYPE_STRING, required=False, is_array=True),
        ],
        child_rules=[ChildRule(TYPE_BINDING, BINDING_SUBTYPE_REST)],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_OPERATION,
        sub_type=OPERATION_SUBTYPE_QUERY,
        factory=MetaOperation,
        attrs=[
            *_OPERATION_COMMON_ATTRS,
            AttrSchema(name=OPERATION_ATTR_MANY, value_type=ATTR_SUBTYPE_BOOLEAN, required=False),
        ],
        child_rules=[ChildRule(TYPE_BINDING, BINDING_SUBTYPE_REST)],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_OPERATION,
        sub_type=OPERATION_SUBTYPE_EVENT,
        factory=MetaOperation,
        attrs=[
            AttrSchema(name=OPERATION_ATTR_OUTPUT_REF, value_type=ATTR_SUBTYPE_STRING, required=True),
            AttrSchema(name=OPERATION_ATTR_KEY, value_type=ATTR_SUBTYPE_STRING, required=False),
        ],
        child_rules=[ChildRule(TYPE_BINDING, BINDING_SUBTYPE_MESSAGING)],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_OPERATION,
        sub_type=OPERATION_SUBTYPE_EXPORT,
        factory=MetaOperation,
        attrs=[
            AttrSchema(name=OPERATION_ATTR_OUTPUT_REF, value_type=ATTR_SUBTYPE_STRING, required=True),
            AttrSchema(
                name=OPERATION_ATTR_FREQUENCY, value_type=ATTR_SUBTYPE_STRING, required=True, allowed_values=FREQUENCIES
            ),
            AttrSchema(name=OPERATION_ATTR_AVAILABLE_BY, value_type=ATTR_SUBTYPE_STRING, required=False),
        ],
        child_rules=[ChildRule(TYPE_BINDING, BINDING_SUBTYPE_FILE)],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_OPERATION,
        sub_type=OPERATION_SUBTYPE_IMPORT,
        factory=MetaOperation,
        attrs=[
            AttrSchema(name=OPERATION_ATTR_INPUT_REF, value_type=ATTR_SUBTYPE_STRING, required=True),
            AttrSchema(
                name=OPERATION_ATTR_FREQUENCY, value_type=ATTR_SUBTYPE_STRING, required=True, allowed_values=FREQUENCIES
            ),
        ],
        child_rules=[ChildRule(TYPE_BINDING, BINDING_SUBTYPE_FILE)],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_BINDING,
        sub_type=BINDING_SUBTYPE_MESSAGING,
        factory=MetaBinding,
        attrs=[
            AttrSchema(
                name=BINDING_ATTR_PROTOCOL,
                value_type=ATTR_SUBTYPE_STRING,
                required=False,
                allowed_values=MESSAGING_PROTOCOLS,
            ),
        ],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_BINDING,
        sub_type=BINDING_SUBTYPE_FILE,
        factory=MetaBinding,
        attrs=[
            AttrSchema(
                name=BINDING_ATTR_TRANSPORT, value_type=ATTR_SUBTYPE_STRING, required=True, allowed_values=FILE_TRANSPORTS
            ),
            AttrSchema(name=BINDING_ATTR_PATH, value_type=ATTR_SUBTYPE_STRING, required=False),
            AttrSchema(name=BINDING_ATTR_FILE_NAME, value_type=ATTR_SUBTYPE_STRING, required=True),
            AttrSchema(
                name=BINDING_ATTR_FORMAT, value_type=ATTR_SUBTYPE_STRING, required=True, allowed_values=FILE_FORMATS
            ),
            AttrSchema(
                name=BINDING_ATTR_COMPRESSION,
                value_type=ATTR_SUBTYPE_STRING,
                required=False,
                allowed_values=FILE_COMPRESSIONS,
            ),
            AttrSchema(
                name=BINDING_ATTR_COMPLETION,
                value_type=ATTR_SUBTYPE_STRING,
                required=False,
                allowed_values=FILE_COMPLETIONS,
            ),
            AttrSchema(
                name=BINDING_ATTR_ENCRYPTION,
                value_type=ATTR_SUBTYPE_STRING,
                required=False,
                allowed_values=FILE_ENCRYPTIONS,
            ),
        ],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_BINDING,
        sub_type=BINDING_SUBTYPE_REST,
        factory=MetaBinding,
        attrs=[
            AttrSchema(
                name=BINDING_ATTR_METHOD,
                value_type=ATTR_SUBTYPE_STRING,
                required=False,
                allowed_values=HTTP_METHODS,
            ),
            AttrSchema(name=BINDING_ATTR_PATH, value_type=ATTR_SUBTYPE_STRING, required=False),
        ],
    )
)
rules_provider.add(
    TypeDefinition(
        type=TYPE_TRANSITION,
        sub_type=TRANSITION_SUBTYPE_ACTION,
        factory=MetaTransition,
        attrs=[
            AttrSchema(name=TRANSITION_ATTR_FROM, value_type=ATTR_SUBTYPE_STRING, required=True, is_array=True),
            AttrSchema(name=TRANSITION_ATTR_TO, value_type=ATTR_SUBTYPE_STRING, required=True),
            AttrSchema(name=TRANSITION_ATTR_CONDITION, value_type=ATTR_SUBTYPE_EXPRESSION, required=False),
            AttrSchema(name=TRANSITION_ATTR_PERMISSION, value_type=ATTR_SUBTYPE_STRING, required=False),
            AttrSchema(name=TRANSITION_ATTR_PUBLIC, value_type=ATTR_SUBTYPE_BOOLEAN, required=False),
        ],
    )
)


#: The embedded shared provider-definition files whose ``extends`` this pack applies.
_EXTENDS_FILES = ("api.json", "transition.json")


def _register(registry: TypeRegistry) -> None:
    for file_name in _EXTENDS_FILES:
        register_extends(registry, file_name)


rules_provider.on_register(_register)
