import base64
import os
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from crew import catalog, runtime
from crew.workspace_base import WorkspaceError


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript(catalog.SCHEMA + runtime.SCHEMA)
        self.project = self.create_project("practice")
        self.other = self.create_project("research")
        env = patch.dict(os.environ, {"HOME": str(self.root)})
        env.start()
        self.addCleanup(env.stop)

    def create_project(self, name):
        path = self.root / name
        path.mkdir()
        return self.call("project.register", path=str(path), name=name)["project_id"]

    def call(self, command, **params):
        if "project_id" not in params and hasattr(self, "project") and not command.startswith("project."):
            params["project_id"] = self.project
        return catalog.handle(self.db, command, params)

    def test_shared_roles_and_prompt_versions(self):
        shared = self.call(
            "role.create",
            display_name="一号",
            group="coordination",
            role_type="coordinator",
            scope="global",
            overlay="用户用语",
        )
        private = self.call("role.create", project_id=self.other, display_name="一号")
        role_id = shared["role_id"]
        self.call("role.join", role_id=role_id, project_id=self.other)
        self.assertEqual(len(self.call("role.list", project_id=self.other)["items"]), 2)
        changed = self.call(
            "role.update", role_id=role_id, template="新模板", display_name="新名", avatar_id="leaf"
        )
        self.assertEqual(
            self.call("role.get", role_id=role_id, project_id=self.other)["display_name"], "新名"
        )
        self.assertEqual(self.call("role.prompt", role_id=role_id)["effective"], "新模板\n\n用户用语")
        self.assertEqual(changed["overlay_version"], shared["overlay_version"])
        with self.assertRaisesRegex(WorkspaceError, "modified"):
            self.call("role.update", role_id=role_id, expected_version=shared["revision"], overlay="过期")
        with self.assertRaises(WorkspaceError):
            self.call("role.get", role_id=private["role_id"])
        self.call("role.archive", role_id=role_id)
        self.assertEqual(self.call("role.list")["items"], [])
        self.assertEqual(len(self.call("role.list", include_archived=True)["items"]), 1)
        self.assertGreater(len(self.call("role.names", group="coordination")["items"]), 1)

    def test_old_prompt_keeps_exact_bytes(self):
        for prompt in ("", " \n遗留\n\n"):
            role = self.call("role.create", template="", overlay=prompt)
            self.assertEqual(self.call("role.prompt", role_id=role["role_id"])["effective"], prompt)

    def test_group_default_and_explicit_role_type(self):
        automatic = self.call("role.create", group="coordination")
        self.assertEqual(automatic["role_type"], "coordinator")
        self.assertIn("安排项目成员", self.call("role.prompt", role_id=automatic["role_id"])["effective"])
        custom = self.call("role.create", group="coordination", role_type="researcher")
        self.assertEqual(custom["role_type"], "researcher")

    def test_avatar_import_validates_content_and_survives_rename(self):
        encoded = (
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jAFkAAAAASUVORK5CYII="
        )
        # Generate a complete, independently checksummed 1x1 RGB bitmap.
        import struct
        import zlib

        def chunk(kind, body):
            return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

        png = (
            b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"\x00\xff\x80\x00"))
            + chunk(b"IEND", b"")
        )
        image = "data:image/png;base64," + base64.b64encode(png).decode()
        role = self.call("role.create", avatar_data=image)
        self.assertEqual(role["avatar_url"], image)
        self.call("role.update", role_id=role["role_id"], display_name="新的名字")
        self.assertEqual(self.call("role.list")["items"][0]["avatar_id"], role["avatar_id"])
        with self.assertRaises(WorkspaceError):
            self.call("role.create", avatar_data="data:image/png;base64," + encoded[:-16])

    def test_worktree_and_rebind(self):
        root = self.root / "repo"
        worktree = self.root / "branch"
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        subprocess.run(
            [
                "git",
                "-C",
                str(root),
                "-c",
                "user.email=test@example.com",
                "-c",
                "user.name=Test",
                "commit",
                "--allow-empty",
                "-qm",
                "seed",
            ],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(root), "worktree", "add", "--quiet", "--detach", str(worktree)], check=True
        )
        p = self.call("project.register", path=str(root))
        self.assertEqual(self.call("project.register", path=str(worktree))["project_id"], p["project_id"])
        self.assertEqual(self.call("project.resolve", path=str(worktree))["project_id"], p["project_id"])
        old = self.root / "practice"
        moved = self.root / "relocated"
        old.rename(moved)
        self.call("project.rebind", project_id=self.project, path=str(moved))
        self.assertEqual(self.call("project.resolve", path=str(moved))["project_id"], self.project)
        old.mkdir()
        with self.assertRaises(WorkspaceError):
            self.call("project.resolve", path=str(old))

    def test_explicit_nested_non_git_projects(self):
        parent = self.root / "practice"
        nested = parent / "module"
        (nested / "deeper").mkdir(parents=True)
        self.assertEqual(self.call("project.resolve", path=str(nested))["project_id"], self.project)
        inner = self.call("project.register", path=str(nested), name="Independent module")
        self.assertNotEqual(inner["project_id"], self.project)
        self.assertEqual(
            self.call("project.resolve", path=str(nested / "deeper"))["project_id"], inner["project_id"]
        )
        self.assertEqual(self.call("project.resolve", path=str(parent))["project_id"], self.project)

    def test_route_markdown_crlf_external_edits(self):
        file = self.root / "rules.md"
        s = (
            "文档头\r\n\r\n| 任务类型 | Agent / CLI | 模型 ID | 命令模板 | 备注 |\r\n"
            "| --- | --- | --- | --- | --- |\r\n"
            "| 范围已明确的后端、契约、测试、非设计性修复 | Codex（`codex exec`） | `old` | 见下「示例」 | 保留 |\r\n"
            '\r\n### 示例\r\n\r\n```sh\r\ncmd -c model_reasoning_effort="high"\r\n```\r\n'
        )
        file.write_bytes(s.encode())
        self.call("route.bind", path=str(file))
        before = self.call("route.explain", type="backend_fix")
        self.assertEqual((before["model"], before["effort"], before["adapter"]), ("old", "high", "codex"))
        self.call(
            "route.update",
            type="backend_fix",
            expected_digest=before["digest"],
            adapter="codex",
            model="new",
            effort="high",
        )
        self.assertEqual(file.read_bytes(), s.replace("`old`", "`new`").encode())
        with self.assertRaises(WorkspaceError) as stale:
            self.call("route.update", type="backend_fix", expected_digest=before["digest"], model="stale")
        self.assertEqual(stale.exception.code, "VERSION_CONFLICT")
        self.assertEqual(self.call("route.explain", type="backend_fix")["model"], "new")

    def test_materialize_and_unknown_role(self):
        route = self.call("route.explain", type="review")
        self.assertEqual(route["adapter"], "agy")
        self.call("route.update", type="review", expected_digest=route["digest"], model="example")
        self.assertEqual(self.call("route.explain", type="review")["model"], "example")
        row = self.call("role.create", project_id=self.other)
        with self.assertRaises(WorkspaceError):
            self.call("route.explain", type="review", role_id=row["role_id"])

    def test_route_ambiguity_and_missing_type(self):
        source = self.root / "ambiguous.md"
        self.call("route.init", path=str(source))
        with source.open("a", encoding="utf-8") as out:
            out.write("| review | codex | x | |\n")
        with self.assertRaises(WorkspaceError) as issue:
            self.call("route.explain", type="review")
        self.assertEqual(issue.exception.code, "ROUTE_CONFLICT")
        self.assertEqual(self.call("route.explain", type="design")["adapter"], "codex")
        with self.assertRaises(WorkspaceError):
            self.call("route.explain", type="unroutable")
