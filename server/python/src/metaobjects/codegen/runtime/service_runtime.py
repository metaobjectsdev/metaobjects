"""The helper runtime of the generated declared-operation shells (ADR-0066 §1, ADR-0067 layers 4
and 5): what a hand-written body is given, what a policy is asked, and how a refusal travels to
the generated routes.

Imported by the output of the ``service`` and ``service-routes`` generators. Depends on the
standard library only, so ``metaobjects eject`` hands it over as plain source. Mirrors the JVM
``BodyContext``, ``PermissionRequest`` and ``ServiceRefusal``.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, Generic, NoReturn, TypeVar

A = TypeVar("A")

#: The ``error`` of a refused permission point with no actor.
UNAUTHENTICATED = "unauthenticated"
#: The ``error`` of a refused permission point with an actor.
FORBIDDEN = "forbidden"
#: The ``error`` of a key that names no row.
NOT_FOUND = "not_found"


class ServiceRefusal(Exception):
    """A permission point or declared operation refused: the status and the body the generated
    routes answer with (``401 {"error": "unauthenticated"}``, ``403 {"error": "forbidden"}``,
    ``404 {"error": "not_found"}``, ``400`` for the input, or ``409 {"error": <code>, ...details}``
    for one of the operation's ``@errors``, ADR-0066 §6 and Amendment 1).

    Raised by the generated service and by :class:`BodyContext`; the generated routes answer it.
    """

    def __init__(self, status: int, body: Mapping[str, Any]) -> None:
        super().__init__(str(body.get("error")))
        self.status = status
        # `error` first, then any details.
        self.body: dict[str, Any] = {"error": body.get("error")}
        self.body.update((k, v) for k, v in body.items() if k != "error")

    @classmethod
    def unauthenticated(cls) -> "ServiceRefusal":
        """401: the policy refused the permission point and there is no actor."""
        return cls(401, {"error": UNAUTHENTICATED})

    @classmethod
    def forbidden(cls) -> "ServiceRefusal":
        """403: the policy refused the permission point for an identified actor."""
        return cls(403, {"error": FORBIDDEN})

    @classmethod
    def permission_denied(cls, actor: Any) -> "ServiceRefusal":
        """401 when *actor* is ``None``, else 403 (ADR-0066 Amendment 1 §3)."""
        return cls.unauthenticated() if actor is None else cls.forbidden()

    @classmethod
    def not_found(cls) -> "ServiceRefusal":
        """404: the key names no row."""
        return cls(404, {"error": NOT_FOUND})

    @classmethod
    def business(cls, code: str, details: Mapping[str, Any] | None = None) -> "ServiceRefusal":
        """409: a business refusal with *code* and its details."""
        return cls(409, {**(details or {}), "error": code})


@dataclass(frozen=True)
class PermissionRequest(Generic[A]):
    """One permission point a declared operation asks the project's policy about: the
    permission, the actor, the key of the addressed row (keyed operations) and the validated
    input. Built by the generated service, never by the project: the Python service layer adds
    the loaded row here when it lands, and a policy written against this one keeps working."""

    #: The permission name (``@permission``, else ``<package>.<operation>``).
    permission: str
    #: The actor, or ``None`` when the request carries none.
    actor: A | None
    #: The key of the addressed row, or ``None``.
    key: Any = None
    #: The validated input, or ``None``.
    input: Any = None


class BodyContext(Generic[A]):
    """What a declared operation's hand-written body is given beside its input: the actor, the
    key of the row a keyed operation addresses, and the way to refuse.

    A class, not a protocol the project implements: the Python service layer (a row loaded under
    a lock, the transaction) adds attributes here when it lands, and a body written against this
    one keeps working."""

    def __init__(self, actor: A | None, key: Any, errors: Iterable[str]) -> None:
        self._actor = actor
        self._key = key
        self._errors = frozenset(errors)

    @property
    def actor(self) -> A | None:
        """The actor, or ``None`` when the request carries none."""
        return self._actor

    @property
    def key(self) -> Any:
        """The key of the row a keyed operation addresses, as its path gave it; ``None``
        otherwise."""
        return self._key

    def refuse(self, code: str, **details: Any) -> NoReturn:
        """Refuse with one of the operation's declared ``@errors``: answers ``409 {"error":
        code, ...details}``. Never returns.

        Raises ``ValueError`` when *code* is not one the operation declares."""
        if code not in self._errors:
            declared = f"it declares {sorted(self._errors)}" if self._errors else "it declares none"
            raise ValueError(
                f'refuse("{code}"): the operation declares no such error; {declared} (add it to @errors)'
            )
        if "error" in details:
            raise ValueError(f'refuse("{code}"): a detail may not be named "error"')
        raise ServiceRefusal.business(code, details)

    def not_found(self) -> NoReturn:
        """Answer ``404 {"error": "not_found"}``: the key names no row. A keyed body reads its
        own row until the Python service layer loads it; never returns."""
        raise ServiceRefusal.not_found()
