"""The GENERATED router, allowlist and models of a list-query corpus entity, imported
from a temp package. Nothing about the allowlist is written by hand here."""
from __future__ import annotations

import importlib
import shutil
import sys
import tempfile
import uuid
from pathlib import Path
from types import ModuleType

from metaobjects import MetaDataLoader
from metaobjects.codegen.generators.entity_model import render_entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
from metaobjects.codegen.generators.report_export_generator import ReportExportGenerator
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.shared.base_types import TYPE_OBJECT


def fixture_dir(*parts: str) -> Path:
    for base in Path(__file__).resolve().parents:
        candidate = base.joinpath("fixtures", *parts)
        if candidate.is_dir():
            return candidate
    raise RuntimeError(f"fixtures/{'/'.join(parts)} not found above {__file__}")


def generated_router(
    meta_json: Path,
    entity_name: str,
    *,
    sort: str = "all",
    report_export: bool = False,
    max_rows: int = 100_000,
) -> ModuleType:
    with tempfile.TemporaryDirectory(prefix="listq-meta-") as tmp:
        shutil.copy(meta_json, Path(tmp) / "meta.json")
        result = MetaDataLoader.from_directory(tmp)
    if result.errors:
        raise RuntimeError("; ".join(f"{e.code}: {e.message}" for e in result.errors))
    entity = next(
        c for c in result.root.children()
        if c.type == TYPE_OBJECT and isinstance(c, MetaObject) and c.name == entity_name
    )
    snake = entity_name.lower()
    package = f"genlist_{uuid.uuid4().hex[:8]}"
    root = Path(tempfile.mkdtemp(prefix="listq-gen-"))
    (root / package).mkdir()
    sources: dict[str, str | None] = {
        "__init__.py": "",
        f"{snake}_filter_allowlist.py": render_filter_allowlist(entity),
        f"{entity_name}.py": render_entity_model(entity),
        f"{snake}_router.py": render_router(entity, sort=sort, report_export=report_export),
    }
    if report_export:
        exp = ReportExportGenerator(max_rows=max_rows)
        sources["report_export_writer.py"] = exp.render_writer()
        sources[f"{snake}_export.py"] = exp.render_report(entity)
    for name, source in sources.items():
        assert source is not None, name
        (root / package / name).write_text(source)
    sys.path.insert(0, str(root))
    try:
        return importlib.import_module(f"{package}.{snake}_router")
    finally:
        sys.path.remove(str(root))
        shutil.rmtree(root)
