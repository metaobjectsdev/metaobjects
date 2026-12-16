"""Model rules: whole-model checks a provider registers (round 2 call 16(a)).

A per-node validator sees one node and can only fail the load. Some checks need the whole
model at once (an API nothing carries, an extract chain whose shapes disagree) and some
findings are advice, not errors. A model rule is that check: a provider registers it beside
its vocabulary (:meth:`TypeRegistry.register_model_rule`), ``metaobjects verify`` runs it once
over the loaded model and reports each finding at its severity. The loader never runs it, so a
rule can never make a model fail to load.

The registry keeps each rule with the provider whose turn registered it, the loader copies the
list onto the root (``MetaRoot.model_rules``), and :func:`check_model_rules` reads it from
there. The shared case format is ``fixtures/model-rules-conformance/``.

TypeScript is the reference (``server/typescript/packages/metadata/src/model-rules.ts`` and
``server/typescript/packages/cli/src/lib/model-rules-check.ts``); the codes, the summary and
the hook's own diagnostic message are the same text.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Iterable, Optional, Protocol, Sequence

if TYPE_CHECKING:
    from .meta.meta_data import MetaData
    from .requirement_check import Diagnostic

#: ``error`` fails ``verify``.
MODEL_RULE_SEVERITY_ERROR = "error"
#: ``warn`` is advice and never fails ``verify``.
MODEL_RULE_SEVERITY_WARN = "warn"
#: The two severities a finding may have.
MODEL_RULE_SEVERITIES = (MODEL_RULE_SEVERITY_ERROR, MODEL_RULE_SEVERITY_WARN)

#: The hook's own diagnostic: a rule threw, or returned a finding with another severity.
ERR_MODEL_RULE_FAILED = "ERR_MODEL_RULE_FAILED"


@dataclass(frozen=True)
class ModelRuleFinding:
    """One finding of a model rule. ``code`` is ``ERR_<NAME>`` or ``WARN_<NAME>``, upper case;
    a ``WARN_`` code may be reported at ``error``. ``node`` is the node the finding is about
    (the runner prints its package-qualified address); ``path`` is the address when the finding
    is about something that is not a node (a settings key). At most one of the two."""

    severity: str
    code: str
    message: str
    node: Optional["MetaData"] = None
    path: Optional[str] = None


@dataclass(frozen=True)
class ModelRuleContext:
    """What a rule may read beside the model. TypeScript passes the project's deploy settings
    (``.metaobjects/settings.json``, ADR-0070), which only TypeScript reads; this port passes
    none, so a rule here never sees settings."""

    settings: object = None


EMPTY_MODEL_RULE_CONTEXT = ModelRuleContext()


class ModelRule(Protocol):
    """A whole-model check. ``check`` runs once per ``verify``, over the loaded model."""

    #: Names the rule in the runner's own diagnostics (a rule that throws). Unique within its provider.
    id: str

    def check(self, root: "MetaData", context: ModelRuleContext) -> Iterable[ModelRuleFinding]: ...


@dataclass(frozen=True)
class RegisteredModelRule:
    """A rule as the registry keeps it: with the provider whose turn registered it (``None``
    outside any provider's turn, a hand-built registry)."""

    rule: ModelRule
    provider_id: Optional[str]


@dataclass(frozen=True)
class ModelRulesSummary:
    """What ``verify`` prints on every run that has a rule to run."""

    #: Rules run.
    rules: int
    #: Providers that registered them; a rule registered outside a provider counts as none.
    providers: int


@dataclass(frozen=True)
class ModelRulesCheckResult:
    """The model-rules gate's result. ``summary`` is ``None`` when no rule is registered."""

    diagnostics: list["Diagnostic"] = field(default_factory=list)
    summary: Optional[ModelRulesSummary] = None


def _rule_name(r: RegisteredModelRule) -> str:
    """How a registered rule is named in a diagnostic about the rule itself."""
    if r.provider_id is None:
        return f'"{r.rule.id}"'
    return f'"{r.rule.id}" of provider "{r.provider_id}"'


def _json_of(value: object) -> str:
    """A severity as ``JSON.stringify`` writes it; ``undefined`` for an absent one, as
    TypeScript prints it."""
    if value is None:
        return "undefined"
    try:
        return json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return json.dumps(str(value), ensure_ascii=False)


def _to_diagnostic(f: ModelRuleFinding) -> "Diagnostic":
    from .requirement_check import Diagnostic
    from .rules_check import rules_address

    path = rules_address(f.node) if f.node is not None else f.path
    return Diagnostic(f.severity, f.code, f.message, path if path else None)


def model_rules_of(root: "MetaData") -> list[RegisteredModelRule]:
    """The rules the load that built *root* registered, in registration order (none for a
    hand-built tree)."""
    return list(getattr(root, "model_rules", ()))


def check_model_rules(
    root: "MetaData",
    registered: Optional[Sequence[RegisteredModelRule]] = None,
    context: Optional[ModelRuleContext] = None,
) -> ModelRulesCheckResult:
    """Run each registered rule once over *root*, in registration order (the rules on the root
    when *registered* is ``None``), and report its findings at the two severities every other
    gate uses. A rule that throws, or returns a finding whose severity is not ``error`` or
    ``warn``, becomes one ``ERR_MODEL_RULE_FAILED``; its other findings are dropped and the
    remaining rules still run."""
    from .requirement_check import Diagnostic

    rules = model_rules_of(root) if registered is None else list(registered)
    if not rules:
        return ModelRulesCheckResult([], None)
    ctx = context if context is not None else EMPTY_MODEL_RULE_CONTEXT
    diagnostics: list[Diagnostic] = []
    for r in rules:
        findings: list[Diagnostic] = []
        why: Optional[str] = None
        try:
            for f in r.rule.check(root, ctx):
                severity = getattr(f, "severity", None)
                if severity not in MODEL_RULE_SEVERITIES:
                    why = (
                        f"returned a finding with severity {_json_of(severity)}; "
                        'a finding\'s severity is "error" or "warn"'
                    )
                    break
                findings.append(_to_diagnostic(f))
        except Exception as exc:  # noqa: BLE001 -- a rule's failure is reported, never raised
            why = f"threw: {exc}"
        if why is not None:
            diagnostics.append(
                Diagnostic(
                    MODEL_RULE_SEVERITY_ERROR,
                    ERR_MODEL_RULE_FAILED,
                    f"model rule {_rule_name(r)} {why}. Its findings are not reported; "
                    "fix the rule or leave its provider out.",
                )
            )
            continue
        diagnostics.extend(findings)
    providers = len({r.provider_id for r in rules if r.provider_id is not None})
    return ModelRulesCheckResult(diagnostics, ModelRulesSummary(len(rules), providers))
