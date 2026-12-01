"""Read and edit a single Markdown route table without interpreting commands."""

import hashlib
import itertools
import os
import re
from pathlib import Path

from . import core
from .workspace_base import WorkspaceError

DEFAULT = """# Crew routes

| Task type | CLI | Model | Effort |
| --- | --- | --- | --- |
| backend_fix | codex | | |
| design | codex | | |
| frontend | agy | | |
| review | agy | | |
| acceptance | agy | | |
"""
COLUMNS = {
    "tasktype": "type",
    "type": "type",
    "任务类型": "type",
    "agent/cli": "adapter",
    "cli": "adapter",
    "adapter": "adapter",
    "宿主": "adapter",
    "modelid": "model",
    "model": "model",
    "模型id": "model",
    "模型": "model",
    "effort": "effort",
    "强度": "effort",
    "思考强度": "effort",
    "命令模板": "example",
    "roletype": "role_type",
    "role": "role_type",
    "角色类型": "role_type",
    "角色": "role_type",
}
TYPES = {
    "UX、前端、文案与视觉": "frontend",
    "架构评审": "review",
    "架构设计": "design",
    "范围已明确的后端、契约、测试、非设计性修复": "backend_fix",
    "需要宿主机真机 / 浏览器复验": "acceptance",
}
ALIASES = {
    "implementation": "backend_fix",
    "implementation_review": "review",
    "backend": "backend_fix",
    "test": "backend_fix",
    "architecture": "design",
    "consultation": "design",
    "ux": "frontend",
}
PREFERRED_ROLES = {
    "backend_fix": "implementer",
    "frontend": "implementer",
    "review": "reviewer",
    "design": "architect",
    "acceptance": "tester",
}
TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,190}")


def _digest(content):
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def _cells(line):
    """Retain raw cell offsets to preserve all surrounding bytes during edits."""
    bars = [m.start() for m in re.finditer(r"(?<!\\)\|", line)]
    if len(bars) < 2 or line[: bars[0]].strip() or line[bars[-1] + 1 :].strip():
        return []
    return [(start + 1, end, line[start + 1 : end].strip()) for start, end in itertools.pairwise(bars)]


def _adapter(cell):
    simple = cell.strip(" `").lower()
    if TOKEN.fullmatch(simple):
        return simple
    matches = set(re.findall(r"`(codex|agy|claude)(?: exec)?`", cell, re.IGNORECASE))
    if len(matches) == 1:
        return matches.pop().lower()
    raise ValueError("ambiguous or unsupported CLI")


def _template_effort(lines, reference):
    matches = re.findall(r"「([^」]+)」", reference)
    if len(matches) != 1:
        return None
    heading = "### " + matches[0]
    starts = [i + 1 for i, line in enumerate(lines) if line.strip() == heading]
    if len(starts) != 1:
        return None
    section = []
    for line in lines[starts[0] :]:
        if line.lstrip().startswith("#"):
            break
        section.append(line)
    found = set(re.findall(r'\bmodel_reasoning_effort=["\']?([a-z]+)', "".join(section)))
    return found.pop() if len(found) == 1 else None


def _parse(content):
    lines = content.splitlines(keepends=True)
    fields, rows, problems = None, [], []
    fence = None
    for i, line in enumerate(lines):
        marker = re.match(r"^\s*(`{3,}|~{3,})", line)
        if marker:
            value = marker[1]
            if fence is None:
                fence = value
            elif value.startswith(fence):
                fence = None
            fields = None
            continue
        if fence:
            continue
        cells = _cells(line)
        if not cells:
            fields = None
            continue
        values = [c[2] for c in cells]
        if fields is None:
            names = [COLUMNS.get(re.sub(r"\s+", "", v).lower()) for v in values]
            if {"type", "adapter", "model"} <= set(names):
                recognized = [n for n in names if n]
                if len(set(recognized)) != len(recognized):
                    raise WorkspaceError("ROUTE_CONFLICT", f"Ambiguous route columns at line {i + 1}")
                if (
                    i + 1 >= len(lines)
                    or not all(re.fullmatch(r":?-{3,}:?", c[2]) for c in _cells(lines[i + 1]))
                    or len(_cells(lines[i + 1])) != len(cells)
                ):
                    raise WorkspaceError("ROUTE_CONFLICT", f"Invalid route table separator at line {i + 2}")
                fields = names
            continue
        if all(re.fullmatch(r":?-{3,}:?", v) for v in values):
            continue
        indices = {n: j for j, n in enumerate(fields) if n}
        label = values[indices["type"]].strip("`") if indices["type"] < len(values) else ""
        task_type = TYPES.get(label, label)
        try:
            if len(cells) != len(fields) or not label:
                raise ValueError("row width or task type")
            adapter = _adapter(values[indices["adapter"]])
            model = values[indices["model"]].strip("`") or None
            effort = None
            if "effort" in indices:
                effort = values[indices["effort"]].strip("`") or None
            if effort is None and "example" in indices:
                effort = _template_effort(lines, values[indices["example"]])
            role_type = values[indices["role_type"]].strip("`") if "role_type" in indices else None
            if any(value and not TOKEN.fullmatch(value) for value in (model, effort)):
                raise ValueError("invalid model or effort")
            editable = [field for field in ("adapter", "model", "effort", "role_type") if field in indices]
            if "或" in values[indices["adapter"]]:
                editable.remove("adapter")
            rows.append(
                (
                    {
                        "type": task_type,
                        "label": label,
                        "adapter": adapter,
                        "model": model,
                        "effort": effort,
                        "role_type": role_type or None,
                        "editable_fields": editable,
                        "line": i + 1,
                    },
                    indices,
                    cells,
                )
            )
        except ValueError as exc:
            problems.append({"type": task_type, "line": i + 1, "reason": str(exc)})
    if not rows and not problems:
        raise WorkspaceError("ROUTE_CONFLICT", "No supported Markdown routing table was found")
    return lines, rows, problems


def _read(path):
    # Keep newline spelling and all untouched text byte-for-byte during edits.
    if path is None:
        return DEFAULT
    if not path.is_file() or path.stat().st_size > 1024 * 1024:
        raise WorkspaceError("INVALID_PATH", "Routing source must be a Markdown file of at most 1 MiB")
    try:
        with path.open("r", encoding="utf-8", newline="") as stream:
            return stream.read()
    except (OSError, UnicodeError) as exc:
        raise WorkspaceError("INVALID_PATH", str(exc)) from exc


def _path(value):
    if not isinstance(value, str) or not value or "\0" in value:
        raise WorkspaceError("INVALID_INPUT", "Missing route source path")
    raw = Path(value).expanduser()
    path = raw.parent.resolve() / raw.name
    if path.suffix.lower() not in (".md", ".markdown") or path.is_symlink():
        raise WorkspaceError("INVALID_PATH", "Select a regular Markdown routing source")
    return path


def _source(project):
    selected = project["route_source"] or os.environ.get("CREW_ROUTES_FILE")
    if selected:
        return _path(selected)
    default = Path.home() / ".cc-switch" / "model-roles.md"
    return _path(str(default)) if default.exists() else None


def _normalize_type(p):
    label = p.get("type") or p.get("task_type")
    if not isinstance(label, str) or not label:
        raise WorkspaceError("INVALID_INPUT", "Task type is required")
    return TYPES.get(label, ALIASES.get(label, label))


def _match(rows, problems, typ):
    if any(issue["type"] == typ for issue in problems):
        raise WorkspaceError("ROUTE_CONFLICT", f"Invalid route for {typ}; inspect route list")
    result = [row for row in rows if row[0]["type"] == typ]
    if len(result) != 1:
        code = "ROUTE_CONFLICT" if result else "ROUTE_NOT_FOUND"
        raise WorkspaceError(code, f"Expected one matching route for {typ}, found {len(result)}")
    return result[0]


def _update(db, p, project, path):
    typ = _normalize_type(p)
    expected = p.get("expected_digest")
    changes = {k: p[k] for k in ("adapter", "model", "effort", "role_type") if k in p}
    if not expected or not changes:
        raise WorkspaceError("INVALID_INPUT", "Provide expected_digest and the route fields to change")
    if (
        any(not isinstance(v, str) or (v and not TOKEN.fullmatch(v)) for v in changes.values())
        or changes.get("adapter") == ""
    ):
        raise WorkspaceError("INVALID_INPUT", "Invalid adapter, model or effort")
    materialize = path is None
    if materialize:
        path = Path(project["root"]) / ".crew/routes.md"
    try:
        with core.lock(path):
            if materialize and path.exists():
                raise WorkspaceError("ROUTE_CONFLICT", "Project routes already exist; bind their path first")
            content = _read(None if materialize else path)
            if _digest(content) != expected:
                raise WorkspaceError("VERSION_CONFLICT", "Routing source has changed; reload its digest")
            lines, rows, problems = _parse(content)
            route, fields, cells = _match(rows, problems, typ)
            changes = {k: v for k, v in changes.items() if (v or None) != route.get(k)}
            if not changes.keys() <= set(route["editable_fields"]):
                raise WorkspaceError("ROUTE_CONFLICT", "Routing table lacks an editable requested column")
            idx = route["line"] - 1
            line = lines[idx]
            for key in sorted(changes, key=fields.get, reverse=True):
                start, end, _ = cells[fields[key]]
                old = line[start:end]
                replacement = changes[key]
                left = len(old) - len(old.lstrip())
                right = len(old) - len(old.rstrip())
                if old.strip().startswith("`") and old.strip().endswith("`") and replacement:
                    replacement = "`" + replacement + "`"
                line = (
                    line[:start]
                    + old[:left]
                    + replacement
                    + (old[-right:] if right and left != len(old) else "")
                    + line[end:]
                )
            lines[idx] = line
            new = "".join(lines)
            _parse(new)
            core.atomic(path, new)
            if materialize:
                db.execute(
                    "UPDATE projects SET route_source=? WHERE project_id=?",
                    (str(path), project["project_id"]),
                )
    except WorkspaceError:
        raise
    except (core.Error, OSError) as exc:
        raise WorkspaceError("INVALID_PATH", str(exc)) from exc
    return {"source": str(path), "digest": _digest(new), "type": typ}


def handle(db, action, p, project):
    project_id = project["project_id"]
    if action in ("init", "bind"):
        path = _path(p.get("path") or str(Path(project["root"]) / ".crew/routes.md"))
        if action == "init":
            try:
                with core.lock(path):
                    if path.exists():
                        raise WorkspaceError("ROUTE_CONFLICT", "Route file exists; use route bind")
                    core.atomic(path, DEFAULT)
            except WorkspaceError:
                raise
            except (core.Error, OSError) as exc:
                raise WorkspaceError("INVALID_PATH", str(exc)) from exc
        content = _read(path)
        _parse(content)
        db.execute("UPDATE projects SET route_source=? WHERE project_id=?", (str(path), project_id))
        return {"project_id": project_id, "source": str(path), "digest": _digest(content)}
    path = _source(project)
    if action == "update":
        return _update(db, p, project, path)
    content = _read(path)
    _, rows, problems = _parse(content)
    meta = {
        "source": str(path) if path else "builtin",
        "digest": _digest(content),
        "writable": path is None or os.access(path, os.W_OK),
    }
    if action == "list":
        return dict(meta, items=[r[0] for r in rows], problems=problems)
    if action != "explain":
        raise WorkspaceError("INVALID_COMMAND", "Unknown routing action")
    route, _, _ = _match(rows, problems, _normalize_type(p))
    query = (
        "SELECT r.role_id,r.role_type,r.display_name,r.runtime_id,i.adapter "
        "FROM roles r JOIN memberships m USING(role_id) LEFT JOIN runtimes i ON i.installation_id=r.runtime_id "
        "WHERE m.project_id=? AND r.archived=0"
    )
    args = [project_id]
    if p.get("role_id"):
        query += " AND r.role_id=?"
        args.append(p["role_id"])
    rows_for_route = db.execute(query + " ORDER BY r.display_name,r.role_id", args)
    candidates = [
        dict(row)
        for row in rows_for_route
        if row["adapter"] in (None, route["adapter"]) and route["role_type"] in (None, row["role_type"])
    ]
    if p.get("role_id") and not candidates:
        raise WorkspaceError("ROUTE_CONFLICT", "Selected role is unavailable for this route")
    preferred = route["role_type"] or PREFERRED_ROLES.get(route["type"])
    candidates.sort(key=lambda c: (c["role_type"] != preferred, c["adapter"] is None))
    return dict(meta, **route, preferred_role_type=preferred, candidates=candidates)
