"""The documented Python install must bring email-validator.

A generated field with `@stringFormat: email` is typed pydantic `EmailStr`, which
imports `email-validator` when the class is defined — so `pip install
"metaobjects[pydantic]"` has to install it, or the generated sign-in code
(`iam`'s `User.email`, an invitation's email field) fails at import. The audit
found the extra carrying plain `pydantic`, which does not. This reads the
distribution's own manifest and expects the e-mail part.
"""
from __future__ import annotations

import tomllib
from pathlib import Path

# tests/unit/test_pydantic_extra_email.py → tests/unit → tests → server/python
_PYPROJECT = Path(__file__).resolve().parents[2] / "pyproject.toml"


def test_pydantic_extra_carries_the_email_part() -> None:
    data = tomllib.loads(_PYPROJECT.read_text(encoding="utf-8"))
    extras: dict[str, list[str]] = data["project"]["optional-dependencies"]
    pydantic_extra = extras["pydantic"]
    assert any(
        req.startswith("pydantic[email]") for req in pydantic_extra
    ), f"the pydantic extra must carry pydantic[email] (email-validator), got {pydantic_extra!r}"
    assert any(
        req.startswith("pydantic[email]>=2.11") for req in pydantic_extra
    ), f"the e-mail part must keep the 2.11 minimum, got {pydantic_extra!r}"