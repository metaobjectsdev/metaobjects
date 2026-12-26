"""Codegen run configuration (the run_gen surface)."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from metaobjects.naming import DEFAULT_COLUMN_NAMING

from .overwrite_policy import HashManifest

#: What generated routers mount under when no ``apiPrefix`` is configured.
DEFAULT_API_PREFIX = "/api"


@dataclass(frozen=True)
class CaptureKeys:
    """How a run that writes nothing (``verify --codegen``) keys what it renders, so it renders
    what ``gen`` writes: each file at the real ``out_dir`` it stands in for, and the files it
    does not render carried from the committed manifest under ``gen_state_dir``, read only."""

    out_dir: str
    gen_state_dir: str | None


@dataclass
class PlanRecord:
    """What the runs of one plan (``gen``'s targets, or ``verify --codegen``'s render of them)
    have emitted so far, keyed as the manifest keys it, and the scope of the orphan sweep that
    follows the plan (``orphan_sweep.sweep_scope``; empty when it sweeps nothing). A generator
    reading the run's output lists these over the committed files the sweep leaves alone."""

    files: dict[str, tuple[str, str | None]] = field(default_factory=dict)
    swept: list[tuple[Path, list[Path]]] = field(default_factory=list)


@dataclass
class GenConfig:
    out_dir: str
    # Where the codegen hash manifest lives (``<gen_state_dir>/.hashes/``, one file per
    # package), which records what this generator wrote so a later run can tell its own
    # output from a hand edit. None disables that detection and falls back to the legacy
    # @generated-marker rule — mirroring TS, where a runGen with no projectRoot also
    # gets weaker guarantees. The CLI always sets it to
    # ``<project>/.metaobjects/.gen-state``. COMMIT the manifest: it is the only thing
    # that makes hand-edit detection work on a machine that did not generate the code.
    gen_state_dir: str | None = None
    # The project the manifest belongs to — the directory holding ``metaobjects/`` and
    # ``.metaobjects/``. Manifest keys are relative to THIS, not to ``out_dir``.
    #
    # They used to be out-dir-relative while the manifest itself is anchored on the
    # project, so two runs with different ``--out`` shared one manifest keyed by names
    # that mean different files: `gen --out /tmp/a` and `gen --out /tmp/b` both record
    # `alarm_names.py`, and run B's hash then claims ownership of run A's file. The
    # manifest is the only thing that can tell "this is exactly what I wrote" from
    # "somebody edited this" on a machine that did not generate the code, so one that can
    # be populated from an unrelated tree and keyed ambiguously is one that can say yes to
    # the wrong file. TS keys project-root-relative, which is also what makes multiple
    # output targets work.
    #
    # None keeps the out-dir-relative keys, so a programmatic caller that never had a
    # project root is unchanged. The CLI always sets it.
    project_root: str | None = None
    # "flat" (the default: every generated module in the out dir) or "package" (a per-object
    # module lands in a subpackage directory keyed by its METADATA package, ``acme::alpha`` ->
    # ``acme/alpha/``). Anything else is REFUSED in __post_init__. The CLI fills it from the
    # top-level ``outputLayout`` key of ``metaobjects.config.yaml``; every
    # path and every relative import goes through ``codegen/import_path.py``.
    output_layout: str = "flat"
    # Python ALWAYS emits the abstract base model — concretes subclass it. Suppression
    # is not implemented in this port (C# has it, behind `dotnet meta gen
    # --emit-abstract-shapes`), so False is REFUSED rather than silently ignored.
    emit_abstract_shapes: bool = True
    emit_package_init: bool = True  # emit an @generated __init__.py so the out dir imports as a package
    # FR-019 (ADR-0026): per-port resolution of a @provided enum's or @provided value
    # object's import module. The module never lives in metadata (ADR-0001) — it is codegen
    # config. ``provided_enum_packages`` maps a declaring metadata package ("acme::shop")
    # to the Python import module; with a single ``provided_enum_namespace`` fallback for
    # the one-module case. A referenced @provided enum or @provided value object whose
    # package resolves to no module is a codegen-time error.
    # The column-naming strategy: read by the ``names`` generator
    # (codegen/generators/names_generator.py) for any field with no explicit
    # ``@column``. The CLI fills it from ``naming.columns`` in
    # ``.metaobjects/config.json`` (ADR-0058), the same setting the runtime
    # ``ObjectManager`` reads from the loaded root. The two must agree, or the
    # constant this generator emits names a different column than the one a row
    # actually lands in.
    column_naming: str = DEFAULT_COLUMN_NAMING
    # The path the generated routers mount under (and the api docs name): ``/api/authors``
    # by default, ``/v1/authors`` for ``/v1``, ``/authors`` for ``""``. The CLI fills it from
    # ``apiPrefix`` in ``metaobjects.config.yaml``, the Python spelling of the TypeScript
    # config's key of the same name.
    api_prefix: str = DEFAULT_API_PREFIX
    # First-time-on-existing-file behaviour. "default" refuses a file that cannot be
    # proved to be generated output; "adopt" records what is on disk as the baseline and
    # writes nothing — the one run a project with no committed manifest can perform (the
    # refusal used to prescribe committing a manifest nothing had yet produced). A value
    # this port does not implement is REFUSED in __post_init__ rather than ignored.
    baseline: str = "default"
    # The names of the generators declared ``handEdits: overwrite``: a hand edit to one of
    # their files is replaced with fresh output (and re-baselined) instead of refused.
    overwrite_hand_edits: frozenset[str] = frozenset()
    # The run's shared manifest session (ADR-0064 decision 1): loaded once, saved once by
    # whoever created it. ``None`` makes ``run_gen`` open its own for the one call and save
    # it before returning, which is what a programmatic caller always got.
    manifest: HashManifest | None = None
    # When set, nothing is written: every emitted file is collected into this dict as
    # ``{path: content}`` instead. ``verify --codegen`` renders into it and compares the bytes
    # with disk in memory, so it creates no temp tree.
    sink: dict[str, str] | None = None
    capture_keys: CaptureKeys | None = None
    plan: PlanRecord | None = None
    provided_enum_namespace: str | None = None
    provided_enum_packages: dict[str, str] = field(default_factory=dict)

    def committed_gen_state_dir(self) -> str | None:
        """Where the committed manifest is read from: the run's gen-state dir, or a capture run's."""
        if self.gen_state_dir is not None:
            return self.gen_state_dir
        return self.capture_keys.gen_state_dir if self.capture_keys is not None else None

    def __post_init__(self) -> None:
        """Refuse a value this port cannot honour, instead of accepting it and ignoring it.

        Two fields here are read by NOTHING — `grep -rn "\\.<field>" src/` returns zero
        for each — so setting one runs clean, reports success and changes not a byte.
        `emit_abstract_shapes` is a knob C# genuinely implements, which made a
        cross-port divergence look like a shared option. (`column_naming` used to be
        the worst of these — `docs/features/field-types.md` named it as this port's
        codegen lever while nothing read it — until the `names` generator gave it a
        reader; see that field's own comment.)

        Neither of the two is WIRED here, because neither can be without work this is
        not: Python codegen always emits the abstract base model and implements one
        output layout. So each refuses the value it cannot deliver, and names the
        surface that can. Detect-and-refuse, never silent-and-wrong — the same call
        `apply_column_naming_strategy` already makes for an unknown strategy.

        Defaults are untouched, so every existing call is unaffected.
        """
        if self.output_layout not in ("flat", "package"):
            raise ValueError(
                f"GenConfig.output_layout={self.output_layout!r}: expected 'flat' or 'package'."
            )
        if self.baseline not in ("default", "adopt"):
            # `fresh` is deliberately absent from this port rather than silently accepted:
            # TypeScript implements it (overwrite from fresh + re-baseline) and this port
            # does not, and taking the value while refusing files anyway is the kind of
            # cross-port lie this whole method exists to prevent.
            raise ValueError(
                f"GenConfig.baseline={self.baseline!r}: this port implements 'default' and "
                "'adopt'. To discard a refused file's content here, delete the file and "
                "re-run — it is then written as new. (TypeScript's '--baseline=fresh' does "
                "that in one step; it is not implemented in this port.)"
            )
        if self.emit_abstract_shapes is not True:
            raise ValueError(
                "GenConfig.emit_abstract_shapes=False: this port always emits the abstract "
                "base model — concretes subclass it — and suppressing it is not implemented "
                "here. The C# port implements the same knob (`dotnet meta gen "
                "--emit-abstract-shapes`); this one would have accepted the value and "
                "emitted the shapes anyway."
            )
