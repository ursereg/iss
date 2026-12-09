"""JSON Schema for the config files (editor autocompletion) and the generated docs/config.md.

`python -m iss.schema > docs/config.md` regenerates the reference."""

from __future__ import annotations

import json
import types
from pathlib import Path
from typing import Any, Literal, Union, get_args, get_origin

from pydantic import BaseModel
from pydantic_core import PydanticUndefined

from iss.config import ProjectConfig, RootConfig, WorkspaceConfig
from iss.util import write_if_changed

SCHEMA_DIR = ".schema"
SCHEMAS: dict[str, type[BaseModel]] = {
    "iss.schema.json": RootConfig,
    "workspace.schema.json": WorkspaceConfig,
    "project.schema.json": ProjectConfig,
}
FILES = {
    "iss.schema.json": "iss.yaml",
    "workspace.schema.json": "workspace.yaml",
    "project.schema.json": "project.yaml",
}


def write_schemas(root: Path) -> list[Path]:
    """Write <root>/.schema/*.schema.json; returns the files that changed."""
    changed = []
    for name, model in SCHEMAS.items():
        path = root / SCHEMA_DIR / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if write_if_changed(path, json.dumps(model.model_json_schema(), indent=2) + "\n"):
            changed.append(path)
    return changed


def _type(ann: Any) -> str:
    origin, args = get_origin(ann), get_args(ann)
    if origin is Literal:
        return " or ".join(f"`{a}`" for a in args)
    if origin in (Union, types.UnionType):
        parts = [a for a in args if a is not type(None)]
        return " or ".join(_type(a) for a in parts) + (" or null" if len(parts) < len(args) else "")
    if origin is dict:
        return f"mapping {_type(args[0])} → {_type(args[1])}"
    if origin is list:
        return f"list of {_type(args[0])}"
    if isinstance(ann, type) and issubclass(ann, BaseModel):
        return f"[{ann.__name__}](#{ann.__name__.lower()})"
    return {str: "string", int: "integer", float: "number", bool: "boolean"}.get(ann, str(ann))


def _default(field: Any) -> str:
    if field.default is PydanticUndefined and field.default_factory is None:
        return "**required**"
    value = field.default_factory() if field.default_factory is not None else field.default
    if isinstance(value, BaseModel):
        return "(defaults)"
    return f"`{json.dumps(value, ensure_ascii=False)}`"


def _nested(ann: Any) -> list[type[BaseModel]]:
    if isinstance(ann, type) and issubclass(ann, BaseModel):
        return [ann]
    return [m for a in get_args(ann) for m in _nested(a)]


def _table(model: type[BaseModel]) -> str:
    rows = ["| key | type | default | description |", "|---|---|---|---|"]
    for name, f in model.model_fields.items():
        desc = (f.description or "").replace("|", "\\|")
        rows.append(f"| `{name}` | {_type(f.annotation)} | {_default(f)} | {desc} |")
    return "\n".join(rows)


def config_markdown() -> str:
    out = [
        "# Configuration reference",
        "",
        "<!-- generated from the pydantic models in src/iss: `uv run python -m iss.schema > docs/config.md` -->",
        "",
        "Unknown keys are errors. A key left empty (`key:`) means its default. "
        "`iss init` and `iss schema` write JSON Schema files to `.schema/` for editor autocompletion.",
    ]
    for schema, model in SCHEMAS.items():
        out += ["", f"## {FILES[schema]}", "", (model.__doc__ or "").strip(), "", _table(model)]
        seen: list[type[BaseModel]] = []
        todo = [m for f in model.model_fields.values() for m in _nested(f.annotation)]
        while todo:
            m = todo.pop(0)
            if m in seen:
                continue
            seen.append(m)
            doc = (m.__doc__ or "").strip()
            out += ["", f"### {m.__name__}", ""] + ([doc, ""] if doc else []) + [_table(m)]
            todo += [n for f in m.model_fields.values() for n in _nested(f.annotation)]
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    print(config_markdown(), end="")
