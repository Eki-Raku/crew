"""Decision and session contracts through the CLI and shared SQLite service."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from crew.workspace import Workspace


CLI = Path(__file__).resolve().parents[1] / "bin" / "crew"


class WorkspaceDecisionCLI(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.project = root / "project"
        self.project.mkdir()
        store = root / "store"
        self.env = dict(os.environ, CREW_WORKSPACE_HOME=str(store), CREW_LANG="en")
        self.ws = Workspace(store / "workspace.sqlite3")
        self.pid = self.cli("project", "register", "--path", ".")["project_id"]

    def cli(self, *args, error=None):
        result = subprocess.run(
            [sys.executable, str(CLI), *args],
            cwd=self.project,
            env=self.env,
            capture_output=True,
            text=True,
            timeout=12,
        )
        self.assertTrue(result.stdout, result.stderr)
        value = json.loads(result.stdout)
        self.assertEqual(0 if error is None else 1, result.returncode, value)
        if error:
            self.assertEqual(error, value["error"]["code"], value)
        return value

    def call(self, command, **p):
        return self.ws.call(command, dict(p, project_id=self.pid))

    def test_listed_project_session_is_a_dispatch_target(self):
        host = self.project / "fixture-host"
        host.write_text('#!/bin/sh\ncase "$*" in\n  *--version*) echo "fixture 1.0" ;;\n'
                        '  *--help*) echo "Usage: resume SESSION_ID --json" ;;\nesac\n')
        host.chmod(0o700)
        runtime = self.call("runtime.register", adapter="codex", path=str(host), probe=True)
        role = self.call("role.create", role_type="implementer", runtime_id=runtime["installation_id"])
        task = self.call("task.create", title="Check results", acceptance_mode="human")
        task_id = task["task_id"]
        binding = dict(role_id=role["role_id"], installation_id=runtime["installation_id"],
                       native_id="exact-native-session", state="idle")
        session = self.call("session.bind", **binding)
        self.call("binding.bind", role_id=role["role_id"], session_id=session["session_id"], source="app:desk")
        self.call("session.bind", **dict(binding, native_id="other-native-session"), task_id=task_id)
        self.call("session.bind", **binding, task_id=task_id)
        listed = self.cli("session", "list")["items"]
        self.assertEqual(2, len(listed))
        target = next(item for item in listed if item["session_id"] == session["session_id"])
        targets = self.call("session.list", task_id=task_id)["items"]
        selected = next(item for item in targets if item["session_id"] == session["session_id"])
        # JavaScript omits an undefined role_id when it serializes the selected target.
        dispatch_target = {key: selected[key] for key in ("session_id", "role_id") if key in selected}
        assignment = self.call("task.dispatch", task_id=task_id, expected_version=task["revision"],
                               **dispatch_target)
        self.assertEqual("codex", target["adapter"])
        self.assertEqual(role["role_id"], target["role_id"])
        self.assertEqual(selected, target)
        self.assertEqual(targets, self.call("session.list", task_id=task_id, role_id=role["role_id"])["items"])
        self.assertEqual([], self.call("session.list", task_id=task_id, role_id="different-role")["items"])
        other = self.project.parent / "other"
        other.mkdir()
        foreign = self.ws.call("project.register", {"path": str(other)})["project_id"]
        self.assertEqual([], self.ws.call("session.list", {"project_id": foreign})["items"])

        attempt = dict(task_id=task_id, attempt_id=assignment["attempt_id"], session_id=target["session_id"])
        self.call("task.observe", **attempt, type="attempt.started", source_event_key="start")
        stopped = self.call("task.observe", **attempt, type="attempt.stopped", source_event_key="stop")
        delivered = self.call("task.deliver", **attempt, role_id=target["role_id"],
                              expected_version=stopped["revision"], policy_revision=1,
                              summary="Fixture verified", evidence=["Test exited 0"])
        display = self.cli("task", "list", "--attention", "mine")["items"][0]["display_attempt"]
        opened = self.cli("session", "open", "--task", task_id, "--role", display["role_id"],
                          "--attempt", display["attempt_id"], "--session", display["session_id"])
        self.assertEqual("resume", opened["action"])
        self.assertEqual([str(host), "resume", binding["native_id"]], opened["argv"])
        self.assertFalse(opened["executed"])

        decision = ("task", "request-changes", "--task", task_id, "--deliverable-id", delivered["deliverable_id"],
                    "--expected-version", str(delivered["revision"]), "--request-id", "human-return")
        returned = self.cli(*decision, "--reason", "Please revise the result")
        self.assertEqual("changes_requested", returned["phase"])
        self.assertEqual(returned, self.cli(*decision, "--reason", "Please revise the result"))
        self.cli(*decision, "--reason", "Conflicting replay", error="REQUEST_CONFLICT")
        history = self.call("task.events", task_id=task_id)["items"]
        self.assertEqual("task.changes_requested", history[-1]["type"])
        self.assertEqual(returned["revision"], history[-1]["revision"])
        self.assertEqual(1, len(returned["attempts"]))


if __name__ == "__main__":
    unittest.main()
