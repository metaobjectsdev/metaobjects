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
from ..meta.meta_data import MetaData
from ..shared.base_types import TYPE_CREDENTIAL, TYPE_SYSTEM

_ATTR_ISSUER_SYSTEM = "issuerSystem"
_ATTR_ISSUER_ORGANIZATION = "issuerOrganization"
_ATTR_MAX_AGE = "maxAge"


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
