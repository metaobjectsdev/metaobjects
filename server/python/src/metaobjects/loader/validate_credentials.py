"""ADR-0070 Amendment 3 -- the rules on a ``credential`` that no reference facet states.

A rule-for-rule port of the TypeScript reference
``server/typescript/packages/metadata/src/loader/credential-validation.ts``. Every port implements
the same rules WITH THE SAME MESSAGE TEXT; ``error-credential-*`` under ``fixtures/conformance/``
are the contract.

  C1 ERR_BAD_ATTR_VALUE   a credential sets both @issuerSystem and @issuerOrganization
  C2 ERR_BAD_ATTR_VALUE   @maxAge is not an unsigned ISO 8601 duration (``P365D``, ``P1Y``, ``PT12H``)
"""

from __future__ import annotations

from ..errors import ErrorCode, MetaError
from ..meta.core.reporting.reporting_constants import ISO_DURATION_RE
from ..meta.core.systems.systems_constants import (
    ROLE_ATTR_HELD_BY,
    ROLE_ATTR_HOLDS,
    ROLE_SUBTYPE_SERVICE,
    ROLE_SUBTYPE_TOKEN,
)
from ..meta.meta_data import MetaData
from ..naming_refs import _declaring_node_for, effective_package_of, top_level_node_of
from ..shared.base_types import TYPE_CREDENTIAL, TYPE_ROLE, TYPE_SYSTEM
from ..validation_types import ReferenceFacet
from .symbol_table import SymbolTable

_ATTR_ISSUER_SYSTEM = "issuerSystem"
_ATTR_ISSUER_ORGANIZATION = "issuerOrganization"
_ATTR_MAX_AGE = "maxAge"
_TYPE_ORGANIZATION = "organization"


def validate_credentials(root: MetaData, errors: list[MetaError]) -> None:
    for system in root.children():
        if system.type != TYPE_SYSTEM:
            continue
        for credential in system.children():
            if credential.type != TYPE_CREDENTIAL:
                continue
            label = f'credential.{credential.sub_type} "{system.name}.{credential.name}"'
            if (
                credential.get_meta_attr(_ATTR_ISSUER_SYSTEM) is not None
                and credential.get_meta_attr(_ATTR_ISSUER_ORGANIZATION) is not None
            ):
                errors.append(
                    MetaError(
                        code=ErrorCode.ERR_BAD_ATTR_VALUE,
                        message=(
                            f"{label} sets both @{_ATTR_ISSUER_SYSTEM} and @{_ATTR_ISSUER_ORGANIZATION}; "
                            "a credential has one issuer, so remove one."
                        ),
                        envelope=credential.source,
                    )
                )
            max_age = credential.get_meta_attr(_ATTR_MAX_AGE)
            if max_age is not None and not (
                isinstance(max_age, str) and max_age.startswith("P") and ISO_DURATION_RE.match(max_age)
            ):
                errors.append(
                    MetaError(
                        code=ErrorCode.ERR_BAD_ATTR_VALUE,
                        message=(
                            f"{label} attribute '@{_ATTR_MAX_AGE}' has value '{max_age}', which is not an "
                            "ISO 8601 duration (for example P365D, P1Y or PT12H)."
                        ),
                        envelope=credential.source,
                    )
                )


def validate_token_holds(root: MetaData, errors: list[MetaError]) -> None:
    """ADR-0070 Amendment 9 -- a ``role.service`` may list a ``role.token`` in ``@holds``
    only when that token's ``@heldBy`` names the service role's system."""
    table: SymbolTable | None = None
    holds_facet = ReferenceFacet(TYPE_ROLE, target_sub_types=(ROLE_SUBTYPE_TOKEN,))
    held_by_facet = ReferenceFacet((_TYPE_ORGANIZATION, TYPE_SYSTEM))
    for system in root.children():
        if system.type != TYPE_SYSTEM:
            continue
        for role in system.children():
            if role.type != TYPE_ROLE or role.sub_type != ROLE_SUBTYPE_SERVICE:
                continue
            raw = role.get_meta_attr(ROLE_ATTR_HOLDS)
            if isinstance(raw, str):
                refs = [raw] if raw else []
            elif isinstance(raw, (list, tuple)):
                refs = [v for v in raw if isinstance(v, str) and v]
            else:
                refs = []
            if not refs:
                continue
            if table is None:
                table = SymbolTable.build(root)
            role_declarer = _declaring_node_for(role, ROLE_ATTR_HOLDS)
            role_pkg = effective_package_of(top_level_node_of(role_declarer))
            for ref in refs:
                found = table.lookup(role_declarer, ref, holds_facet, role_pkg)
                if found.ambiguous is not None or not found.path:
                    continue
                token = found.path[-1]
                if token.type != TYPE_ROLE or token.sub_type != ROLE_SUBTYPE_TOKEN:
                    continue
                token_address = f"{found.path[0].resolution_key()}.{token.name}"
                held_by_node: MetaData | None = None
                held_by_raw = token.get_meta_attr(ROLE_ATTR_HELD_BY)
                if isinstance(held_by_raw, str) and held_by_raw:
                    token_declarer = _declaring_node_for(token, ROLE_ATTR_HELD_BY)
                    token_pkg = effective_package_of(top_level_node_of(token_declarer))
                    held_found = table.lookup(token_declarer, held_by_raw, held_by_facet, token_pkg)
                    if held_found.ambiguous is None and held_found.path:
                        held_by_node = held_found.path[-1]
                if held_by_node is system:
                    continue
                if held_by_node is None:
                    message = (
                        f'role.service "{system.name}.{role.name}" @{ROLE_ATTR_HOLDS} "{token_address}", '
                        f"which declares no @{ROLE_ATTR_HELD_BY}; a role may hold a token only when the "
                        f'token\'s @{ROLE_ATTR_HELD_BY} names its system "{system.resolution_key()}".'
                    )
                else:
                    message = (
                        f'role.service "{system.name}.{role.name}" @{ROLE_ATTR_HOLDS} "{token_address}", '
                        f'whose @{ROLE_ATTR_HELD_BY} is "{held_by_node.resolution_key()}" '
                        f"({held_by_node.type}.{held_by_node.sub_type}), not system "
                        f'"{system.resolution_key()}"; the owner of the token decides which system may hold it.'
                    )
                errors.append(
                    MetaError(
                        code=ErrorCode.ERR_TOKEN_NOT_HELD_BY_SYSTEM,
                        message=message,
                        envelope=role.source,
                    )
                )
