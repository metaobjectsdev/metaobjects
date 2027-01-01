"""Conformance: the Python generator registry vs the canonical stable-name manifest.

ADR-0021 D3. ``fixtures/generator-registry-conformance/registry.json`` is the
single cross-port source of truth for generator stable names. This test asserts
that the Python ``GENERATOR_REGISTRY`` exposes EXACTLY the set of stable names
whose manifest ``ports`` array includes ``python`` — no extras, none missing —
and that every Python entry's tier AND layer agree with the manifest.

If this fails, the registry and the manifest disagree. The manifest is canonical:
do NOT edit it to make this pass — fix the Python registry (or report the diff).
"""
from __future__ import annotations

import json
from pathlib import Path

from metaobjects.codegen.generator_registry import GENERATOR_REGISTRY, GeneratorBuildContext

from . import eject_contract

PORT = "python"


def _find_manifest() -> Path:
    """Walk up to the repo root (the dir holding both ``fixtures/`` and ``server/``)."""
    p = Path(__file__).resolve()
    while p != p.parent:
        if (p / "fixtures").is_dir() and (p / "server").is_dir():
            manifest = p / "fixtures" / "generator-registry-conformance" / "registry.json"
            if manifest.is_file():
                return manifest
        p = p.parent
    raise RuntimeError(
        "fixtures/generator-registry-conformance/registry.json not found "
        "(walked up looking for a dir containing both fixtures/ and server/)"
    )


def _manifest_python_slice() -> dict[str, dict]:
    manifest = json.loads(_find_manifest().read_text())
    generators = manifest["generators"]
    return {
        name: spec
        for name, spec in generators.items()
        if PORT in spec.get("ports", [])
    }


def test_registry_name_set_equals_manifest_python_slice() -> None:
    # A name the shared file expects here and lists as a pending census gap is the eject
    # contract's to report (test_eject_contract.py), which fails once it is registered.
    expected = set(_manifest_python_slice().keys()) - set(eject_contract.pending("census"))
    actual = set(GENERATOR_REGISTRY.keys())

    extras = sorted(actual - expected)
    missing = sorted(expected - actual)

    assert actual == expected, (
        "Python GENERATOR_REGISTRY disagrees with the canonical manifest "
        "(fixtures/generator-registry-conformance/registry.json).\n"
        f"  extras (in registry, NOT expected for python): {extras}\n"
        f"  missing (expected for python, NOT in registry): {missing}\n"
        "The manifest is canonical — fix the registry, do NOT edit the manifest."
    )


def test_registry_tiers_agree_with_manifest() -> None:
    py_slice = _manifest_python_slice()
    mismatches = []
    for name, spec in py_slice.items():
        if name not in GENERATOR_REGISTRY:
            continue  # name-set test reports this
        expected_tier = spec["tier"]
        actual_tier = GENERATOR_REGISTRY[name].tier
        if actual_tier != expected_tier:
            mismatches.append(
                f"{name}: registry tier={actual_tier!r} != manifest tier={expected_tier!r}"
            )
    assert not mismatches, "tier disagreement vs manifest:\n  " + "\n  ".join(mismatches)


def test_registry_layers_agree_with_manifest() -> None:
    py_slice = _manifest_python_slice()
    mismatches = []
    for name, spec in py_slice.items():
        if name not in GENERATOR_REGISTRY:
            continue  # name-set test reports this
        expected_layer = spec["layer"]
        actual_layer = GENERATOR_REGISTRY[name].layer
        if actual_layer != expected_layer:
            mismatches.append(
                f"{name}: registry layer={actual_layer!r} != manifest layer={expected_layer!r}"
            )
    assert not mismatches, "layer disagreement vs manifest:\n  " + "\n  ".join(mismatches)


def test_every_manifest_entry_declares_one_of_the_seven_layers() -> None:
    # The closed set, spelled out rather than imported from the code: importing the
    # port's own tuple would make the gate agree with whatever the code says.
    allowed = {"model", "persistence", "service", "api", "client", "docs", "capability"}
    manifest = json.loads(_find_manifest().read_text())
    bad = sorted(
        f"{name}={spec.get('layer')!r}"
        for name, spec in manifest["generators"].items()
        if spec.get("layer") not in allowed
    )
    assert not bad, (
        f"manifest entries with a missing or unknown layer (allowed: {sorted(allowed)}): {bad}"
    )


def test_registry_python_slice_tiers_are_native_or_neutral() -> None:
    # The Python slice is native, plus the neutral docs generators (requirements, agent-docs).
    # Each entry's tier is held to the manifest by test_registry_tiers_agree_with_manifest.
    assert all(e.tier in ("native", "neutral") for e in GENERATOR_REGISTRY.values()), (
        "Every Python registry entry must be tier 'native' or 'neutral'; found: "
        + ", ".join(f"{k}={v.tier}" for k, v in GENERATOR_REGISTRY.items() if v.tier not in ("native", "neutral"))
    )


def test_registry_factories_construct_without_throwing() -> None:
    # Each registered factory must build a Generator (with a .name) without raising —
    # given an EMPTY build context, which is what `--list` has. `render-helper` needs a
    # template root for its drift gate and must still construct without one.
    for name, entry in GENERATOR_REGISTRY.items():
        gen = entry.factory(GeneratorBuildContext())
        assert hasattr(gen, "name"), f"{name}: factory produced a non-Generator"


def test_every_python_entry_names_its_json_door() -> None:
    """Each generator says which case of the JSON-name door corpus drives its output, or why
    it has no door (``@jsonName``)."""
    corpus = _find_manifest().parents[1] / "json-name-conformance" / "doors" / "cases.json"
    cases = {c["name"] for c in json.loads(corpus.read_text(encoding="utf-8"))["cases"]}
    for name, spec in _manifest_python_slice().items():
        door = spec.get("jsonDoor")
        if isinstance(door, dict):
            assert door.get("none"), f"{name}: a generator with no door says why"
        else:
            assert door in cases, f"{name}: jsonDoor {door!r} is not a case the door runner runs"
