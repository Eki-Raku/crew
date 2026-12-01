"""Project identities, memberships and versioned role configuration."""

import base64
import binascii
import hashlib
import os
from pathlib import Path

from . import core, routing
from .context_store import project_scope
from .presets import PRESETS
from .workspace_base import WorkspaceError, now, uid

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    project_id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT NOT NULL,
    scope_key TEXT NOT NULL UNIQUE, route_source TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_paths (
    path TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects
);
CREATE INDEX IF NOT EXISTS project_paths_project ON project_paths(project_id);
CREATE TABLE IF NOT EXISTS roles (
    role_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, group_name TEXT NOT NULL,
    role_type TEXT NOT NULL, avatar_id TEXT NOT NULL, runtime_id TEXT,
    max_instances INTEGER NOT NULL, scope TEXT NOT NULL, template TEXT,
    overlay TEXT NOT NULL, overlay_version INTEGER NOT NULL, archived INTEGER NOT NULL,
    revision INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
    project_id TEXT NOT NULL REFERENCES projects, role_id TEXT NOT NULL REFERENCES roles,
    PRIMARY KEY(project_id,role_id)
);
CREATE TABLE IF NOT EXISTS role_revisions (
    role_id TEXT NOT NULL REFERENCES roles, revision INTEGER NOT NULL,
    template_version TEXT NOT NULL, default_prompt TEXT NOT NULL, overlay TEXT NOT NULL,
    overlay_version INTEGER NOT NULL, display_name TEXT NOT NULL, PRIMARY KEY(role_id,revision)
);
CREATE TABLE IF NOT EXISTS role_avatars (
    avatar_id TEXT PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL
);
"""

NAMES = {
    "coordination": ("罗盘", "北辰", "信标", "曙光", "经纬", "晨星"),
    "execution": ("青铜", "岩松", "白帆", "潮汐", "溪石", "飞羽"),
}
AVATARS = ("compass", "orbit", "leaf", "comet", "wave", "ember", "peak", "moon")


def _text(value, label, *, empty=False, limit=160):
    if not isinstance(value, str) or (not empty and not value.strip()) or len(value) > limit or "\0" in value:
        raise WorkspaceError("INVALID_INPUT", f"Invalid {label}")
    return value


def _directory(p):
    path = (
        Path(_text(p.get("path") or p.get("project") or os.getcwd(), "project path", limit=4096))
        .expanduser()
        .resolve()
    )
    if not path.is_dir():
        raise WorkspaceError("INVALID_PATH", f"Project directory does not exist: {path}")
    return path


def _project(db, project_id):
    row = db.execute("SELECT * FROM projects WHERE project_id=?", (project_id,)).fetchone()
    if row is None:
        raise WorkspaceError("PROJECT_NOT_FOUND", "Project directory or ID is not registered")
    return dict(row)


def _scope(path, *, explicit=False, deadline=None):
    root = core.project_root(path)
    try:
        key, identity = project_scope(root, deadline=deadline)
    except core.Error as exc:
        raise WorkspaceError("INVALID_PATH", str(exc)) from exc
    git = identity.startswith("git:")
    if not git and explicit:
        root = path
        key = hashlib.sha256(("directory:" + str(path)).encode()).hexdigest()
    return root, key, git


def _find_project(db, path, scope, *, inherit):
    found = db.execute("SELECT project_id FROM projects WHERE scope_key=?", (scope,)).fetchone()
    if inherit:
        # Explicit registration may nest independent non-Git projects. Only an
        # implicit lookup should inherit its nearest registered directory.
        for directory in (path, *path.parents):
            nearest = db.execute(
                "SELECT project_id FROM project_paths WHERE path=?", (str(directory),)
            ).fetchone()
            if nearest:
                found = nearest
                break
    return found


def _project_action(db, action, p):
    if action == "list":
        return {"items": [dict(r) for r in db.execute("SELECT * FROM projects ORDER BY name,project_id")]}
    if action == "resolve" and p.get("project_id"):
        return _project(db, p["project_id"])
    if action not in ("register", "rebind", "resolve"):
        raise WorkspaceError("INVALID_COMMAND", "Unknown project action")
    path = _directory(p)
    root, scope, git = _scope(path, explicit=action != "resolve")
    found = _find_project(db, path, scope, inherit=not git and action == "resolve")
    if action == "resolve":
        return _project(db, found[0] if found else None)
    if action == "rebind":
        project_id = _project(db, p.get("project_id"))["project_id"]
        if found and found[0] != project_id:
            raise WorkspaceError("VERSION_CONFLICT", "Directory belongs to a different project")
        # The canonical root can move; stale former roots must not capture a new checkout.
        old_root = _project(db, project_id)["root"]
        if old_root != str(root):
            db.execute("DELETE FROM project_paths WHERE path=? AND project_id=?", (old_root, project_id))
        db.execute(
            "UPDATE projects SET scope_key=?,root=? WHERE project_id=?", (scope, str(root), project_id)
        )
    elif found:
        project_id = found[0]
        # Subdirectories resolve to their existing root without accumulating aliases.
        if (root / ".git").exists():
            db.execute("INSERT OR IGNORE INTO project_paths VALUES (?,?)", (str(root), project_id))
        return _project(db, project_id)
    else:
        project_id = uid()
        name = _text(p.get("name") or root.name or str(root), "project name")
        db.execute(
            "INSERT INTO projects(project_id,name,root,scope_key,created_at) VALUES (?,?,?,?,?)",
            (project_id, name, str(root), scope, now()),
        )
    owner = db.execute("SELECT project_id FROM project_paths WHERE path=?", (str(root),)).fetchone()
    if owner and owner[0] != project_id:
        raise WorkspaceError(
            "VERSION_CONFLICT", "Directory is registered to another project; rebind its prior owner"
        )
    db.execute("INSERT OR IGNORE INTO project_paths VALUES (?,?)", (str(root), project_id))
    return _project(db, project_id)


def _role(db, p):
    role_id = p.get("role_id") or p.get("id")
    row = db.execute(
        "SELECT r.* FROM roles r JOIN memberships m USING(role_id) WHERE m.project_id=? AND r.role_id=?",
        (p.get("project_id"), role_id),
    ).fetchone()
    if row is None:
        raise WorkspaceError("NOT_FOUND", "Role is not a member of this project")
    return dict(row)


def _names(db, group, project_id):
    if group not in NAMES:
        raise WorkspaceError("INVALID_INPUT", "Unknown role group")
    used = {
        r[0]
        for r in db.execute(
            "SELECT display_name FROM roles JOIN memberships USING(role_id) WHERE project_id=?", (project_id,)
        )
    }
    return [name for name in NAMES[group] if name not in used]


def _image_size(image, mime):
    if mime == "image/png":
        if image[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR":
            return None
        pos, has_data = 8, False
        while pos + 12 <= len(image):
            end = pos + 8 + int.from_bytes(image[pos : pos + 4], "big")
            if end + 4 > len(image) or binascii.crc32(image[pos + 4 : end]) != int.from_bytes(
                image[end : end + 4], "big"
            ):
                return None
            kind = image[pos + 4 : pos + 8]
            if kind == b"IDAT":
                has_data = True
            if kind == b"IEND":
                if has_data and end == pos + 8 and end + 4 == len(image):
                    return int.from_bytes(image[16:20], "big"), int.from_bytes(image[20:24], "big")
                return None
            pos = end + 4
    elif image.startswith(b"\xff\xd8") and image.endswith(b"\xff\xd9"):
        pos, size = 2, None
        while pos + 4 <= len(image) and image[pos] == 255:
            while pos + 1 < len(image) and image[pos + 1] == 255:
                pos += 1
            marker = image[pos + 1]
            length = int.from_bytes(image[pos + 2 : pos + 4], "big")
            if length < 2 or pos + 2 + length > len(image):
                return None
            if marker in (0xC0, 0xC1, 0xC2) and length >= 8:
                size = (
                    int.from_bytes(image[pos + 7 : pos + 9], "big"),
                    int.from_bytes(image[pos + 5 : pos + 7], "big"),
                )
            if marker == 0xDA:
                return size
            pos += 2 + length
    return None


def _store_avatar(db, data):
    if not isinstance(data, str) or len(data) > 2_800_000:
        raise WorkspaceError("INVALID_INPUT", "Avatar exceeds the 2 MiB limit")
    header, _, encoded = data.partition(",")
    if header not in ("data:image/png;base64", "data:image/jpeg;base64"):
        raise WorkspaceError("INVALID_INPUT", "Choose a PNG or JPEG avatar")
    mime = header[5:-7]
    try:
        image = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise WorkspaceError("INVALID_INPUT", "Invalid avatar encoding") from exc
    size = _image_size(image, mime)
    if not size or not all(0 < n <= 2048 for n in size) or len(image) > 2 * 1024 * 1024:
        raise WorkspaceError("INVALID_INPUT", "Invalid image; use an avatar up to 2048 × 2048 and 2 MiB")
    avatar_id = "image-" + hashlib.sha256(image).hexdigest()
    db.execute("INSERT OR IGNORE INTO role_avatars VALUES (?,?,?)", (avatar_id, mime, image))
    return avatar_id


def _present(db, role):
    role = dict(role)
    if role["avatar_id"].startswith("image-"):
        row = db.execute(
            "SELECT mime,image FROM role_avatars WHERE avatar_id=?", (role["avatar_id"],)
        ).fetchone()
        if row:
            role["avatar_url"] = f"data:{row['mime']};base64," + base64.b64encode(row["image"]).decode(
                "ascii"
            )
    return role


def _prompt(role):
    template = role["template"]
    if template is None:
        if role["role_type"] in ("coordinator", "architect"):
            template = "明确目标、任务范围和验收要求，安排项目成员，核对交付并记录决定。"
        else:
            template = PRESETS.get(role["role_type"], {}).get("instructions", "")
    version = hashlib.sha256(template.encode()).hexdigest()
    parts = [part for part in (template, role["overlay"]) if part]
    return {
        "role_id": role["role_id"],
        "default_prompt": template,
        "template_version": version,
        "overlay": role["overlay"],
        "overlay_version": role["overlay_version"],
        "effective": "\n\n".join(parts),
    }


def _role_action(db, action, p):
    project_id = p.get("project_id")
    if action == "avatars":
        return {"items": list(AVATARS)}
    if action == "names":
        return {"items": _names(db, p.get("group") or "execution", project_id)}
    _project(db, project_id)
    if action == "list":
        query = "SELECT r.* FROM roles r JOIN memberships m USING(role_id) WHERE m.project_id=?"
        args = [project_id]
        if not p.get("include_archived"):
            query += " AND archived=0"
        if p.get("group") is not None:
            query += " AND group_name=?"
            args.append(p["group"])
        return {
            "items": [
                _present(db, row)
                for row in db.execute(query + " ORDER BY group_name,display_name,role_id", args)
            ]
        }
    if action == "join":
        role_id = p.get("role_id")
        role = db.execute("SELECT scope FROM roles WHERE role_id=?", (role_id,)).fetchone()
        if not role or role[0] != "global":
            raise WorkspaceError("INVALID_INPUT", "Only global roles can join another project")
        db.execute("INSERT OR IGNORE INTO memberships VALUES (?,?)", (project_id, role_id))
        return _present(db, _role(db, p))
    if action == "get":
        return _present(db, _role(db, p))
    if action == "prompt":
        return _prompt(_role(db, p))
    if action not in ("create", "update", "archive", "disable", "enable", "rename"):
        raise WorkspaceError("INVALID_COMMAND", "Unknown role action")

    create = action == "create"
    if create:
        group = p.get("group_name", p.get("group", "execution"))
        role_type = "coordinator" if group == "coordination" else "implementer"
        old = {
            "role_id": uid(),
            "display_name": None,
            "group_name": group,
            "role_type": role_type,
            "avatar_id": AVATARS[1],
            "runtime_id": None,
            "max_instances": 1,
            "scope": "project",
            "template": None,
            "overlay": "",
            "overlay_version": 1,
            "archived": 0,
            "revision": 0,
            "created_at": now(),
        }
    else:
        old = _role(db, p)
    expected = p.get("expected_version")
    if expected is not None and expected != old["revision"]:
        raise WorkspaceError("VERSION_CONFLICT", "Role was modified; reload before updating")
    new = dict(old)
    for key in ("role_type", "avatar_id", "runtime_id", "max_instances", "scope", "template", "overlay"):
        if key in p:
            new[key] = p[key]
    new["group_name"] = p.get("group_name", p.get("group", old["group_name"]))
    if new["group_name"] not in NAMES or new["scope"] not in ("global", "project"):
        raise WorkspaceError("INVALID_INPUT", "Invalid role group or scope")
    if not create and new["scope"] != old["scope"]:
        raise WorkspaceError("INVALID_INPUT", "Scope is fixed by role creation")
    new["display_name"] = p.get("display_name", p.get("name", old["display_name"]))
    if create and new["display_name"] is None:
        available = _names(db, new["group_name"], project_id)
        new["display_name"] = available[0] if available else f"{new['role_type']}-{new['role_id'][:6]}"
    _text(new["display_name"], "display name")
    _text(new["role_type"], "role type")
    if p.get("avatar_data") is not None:
        new["avatar_id"] = _store_avatar(db, p["avatar_data"])
    if (
        new["avatar_id"] not in AVATARS
        and not db.execute("SELECT 1 FROM role_avatars WHERE avatar_id=?", (new["avatar_id"],)).fetchone()
    ):
        raise WorkspaceError("INVALID_INPUT", "Unknown avatar ID")
    if type(new["max_instances"]) is not int or not 1 <= new["max_instances"] <= core.MAX_INSTANCES_LIMIT:
        raise WorkspaceError("INVALID_INPUT", "Invalid maximum parallel instances")
    if (
        new["runtime_id"] is not None
        and not db.execute("SELECT 1 FROM runtimes WHERE installation_id=?", (new["runtime_id"],)).fetchone()
    ):
        raise WorkspaceError("NOT_FOUND", "Unknown runtime installation")
    if new["template"] is not None:
        _text(new["template"], "role template", empty=True, limit=65536)
    _text(new["overlay"], "role prompt overlay", empty=True, limit=65536)
    archived = p.get("archived", p.get("disabled", bool(old["archived"])))
    if type(archived) not in (bool, int) or archived not in (True, False):
        raise WorkspaceError("INVALID_INPUT", "Invalid archived flag")
    new["archived"] = int(
        True if action in ("archive", "disable") else False if action == "enable" else archived
    )
    if not create and new == old:
        return _present(db, old)
    new["revision"] += 1
    if not create and new["overlay"] != old["overlay"]:
        new["overlay_version"] += 1
    if create:
        columns = list(new)
        db.execute(
            f"INSERT INTO roles ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)})",
            tuple(new.values()),
        )
        db.execute("INSERT INTO memberships VALUES (?,?)", (project_id, new["role_id"]))
    else:
        columns = [k for k in new if k not in ("role_id", "created_at")]
        db.execute(
            "UPDATE roles SET " + ",".join(k + "=?" for k in columns) + " WHERE role_id=?",
            [new[k] for k in columns] + [new["role_id"]],
        )
    prompt = _prompt(new)
    db.execute(
        "INSERT INTO role_revisions VALUES (?,?,?,?,?,?,?)",
        (
            new["role_id"],
            new["revision"],
            prompt["template_version"],
            prompt["default_prompt"],
            new["overlay"],
            new["overlay_version"],
            new["display_name"],
        ),
    )
    return _present(db, new)


def handle(db, command, p):
    group, _, action = command.partition(".")
    if group == "project":
        return _project_action(db, action, p)
    if group == "role":
        return _role_action(db, action, p)
    if group == "route":
        return routing.handle(db, action, p, _project(db, p.get("project_id")))
    raise WorkspaceError("INVALID_COMMAND", f"Unknown catalog command {command}")
