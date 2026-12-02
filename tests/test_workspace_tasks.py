from contextlib import closing
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from _platform import make_link

from crew import core
from crew.workspace import Workspace
from crew.workspace_base import WorkspaceError


class WorkspaceTasks(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.ws = Workspace(self.root / "state.sqlite3")
        self.pid = self.ws.call("project.register", {"path": str(self.root)})["project_id"]
        self.ws.call("route.init", {"project_id": self.pid, "path": str(self.root / "routes.md")})
        self.owner = self.ws.call(
            "role.create", {"project_id": self.pid, "role_type": "coordinator", "group": "coordination"}
        )["role_id"]
        self.task = self.ws.call(
            "task.create",
            {
                "project_id": self.pid,
                "title": "test delivery",
                "workflow": "independent_review",
                "accountable_role_id": self.owner,
                "scope": {"allowed_paths": ["src"]},
            },
        )
        self.impl = self.worker("codex", "implementer", "impl-native")
        self.reviewer = self.worker("agy", "reviewer", "review-native")
        self.binding = self.ws.call(
            "binding.bind", {"project_id": self.pid, "role_id": self.owner, "source": "app:test"}
        )["binding_id"]

    def worker(self, adapter, role_type, native, **profile):
        runtime = self.ws.call("runtime.register", {"adapter": adapter, "path": sys.executable, **profile})[
            "installation_id"
        ]
        role = self.ws.call(
            "role.create", {"project_id": self.pid, "role_type": role_type, "runtime_id": runtime}
        )["role_id"]
        s = self.ws.call(
            "session.bind",
            {
                "project_id": self.pid,
                "role_id": role,
                "task_id": self.task["task_id"],
                "installation_id": runtime,
                "native_id": native,
                "state": "idle",
            },
        )
        return {"role_id": role, "session_id": s["session_id"]}

    def call(self, name, update=None, **kw):
        args = {"project_id": self.pid, "task_id": self.task["task_id"]}
        if update:
            args.update(update)
        args.update(kw)
        return self.ws.call("task." + name, args)

    def act(self, name, **p):
        p.setdefault("expected_version", self.call("get")["revision"])
        return self.call(name, p)

    def start(self, w):
        dispatch = self.act("dispatch", **w, binding_id=self.binding)
        assignment = dict(w, attempt_id=dispatch["attempt_id"])
        self.call("observe", assignment, type="attempt.started", source_event_key="start")
        return assignment

    def close_worker(self, assignment):
        return self.call("observe", assignment, type="attempt.stopped", source_event_key="stop")

    def submit(self, a, **kw):
        return self.act(
            "deliver",
            **a,
            summary="tested delivery",
            evidence=["test exited 0"],
            policy_revision=self.call("get")["policy_revision"],
            **kw,
        )

    def assertCode(self, code, action):
        with self.assertRaises(WorkspaceError) as raised:
            action()
        self.assertEqual(code, raised.exception.code, str(raised.exception))

    def test_dashboard_search_and_urgent_order_apply_before_pagination(self):
        other = self.ws.call("task.create", {"project_id": self.pid, "title": "later task"})
        self.assertEqual(self.call("list", search="delivery", limit=1)["items"][0]["task_id"], self.task["task_id"])
        self.assertEqual(self.call("list", search="%")["items"], [])
        self.assertNotEqual(other["task_id"], self.task["task_id"])
        assignment = self.start(self.impl)
        self.close_worker(assignment)
        delivery = self.submit(assignment)
        review = self.start(self.reviewer)
        self.close_worker(review)
        self.act("review", **review, deliverable_id=delivery["deliverable_id"],
                 policy_revision=1, verdict="pass", summary="clear to sign off")
        self.ws.call("task.create", {"project_id": self.pid, "title": "newest"})
        result = self.call("list", order="attention", attention="mine", limit=1)
        self.assertEqual((result["items"][0]["task_id"], result["next_cursor"]), (self.task["task_id"], 1))

    def test_only_exact_external_session_end_releases_a_manual_assignment(self):
        worker = self.start(self.impl)
        end = {"hook_event_name": "SessionEnd", "session_id": "impl-native"}
        with patch.dict(os.environ, {"CREW_ATTEMPT_ID": ""}):
            self.ws.receive(str(self.root), "codex", end)
        with patch.dict(os.environ, {"CREW_ATTEMPT_ID": worker["attempt_id"]}):
            self.ws.receive(str(self.root), "codex", dict(end, hook_event_name="Stop"))
            self.assertEqual(self.call("get")["active_attempt"]["run_state"], "running")
            self.ws.receive(str(self.root), "codex", end)
            self.ws.receive(str(self.root), "codex", end)
        self.assertEqual(self.call("get")["active_attempt"]["run_state"], "stopped")
        events = self.call("events")["items"]
        self.assertEqual(sum(e["type"] == "attempt.stopped" for e in events), 1)

    def test_artifact_changes_rollback_each_stage_and_leave_writer_available(self):
        src = self.root / 'src'
        src.mkdir()
        first = src / 'first'
        first.write_bytes(b'first')
        last = src / 'last'
        last.write_bytes(b'initial')
        assignment = self.start(self.impl)
        self.close_worker(assignment)
        files = ['src/first', 'src/last']

        def state():
            task = self.call('get')
            return task['phase'], task['revision'], task['deliverable_id'], self.call('events')['items']

        original = core.ArtifactSnapshot.read
        def race(snapshot, name, **kwargs):
            if name == 'src/last':
                # An independent SQLite writer can enter during the last file's observation.
                with closing(sqlite3.connect(self.ws.path, timeout=0)) as writer, writer:
                    writer.execute('BEGIN IMMEDIATE')
                    writer.rollback()
                substitute = src / 'substitute'
                substitute.write_bytes(b'first')
                substitute.replace(first)
            return original(snapshot, name, **kwargs)

        def check(action):
            before = state()
            with patch.object(core.ArtifactSnapshot, 'read', race):
                self.assertCode('INVALID_EVIDENCE', action)
            self.assertEqual(state(), before)

        check(lambda: self.submit(assignment, files=files))
        delivered = self.submit(assignment, files=files)
        review = self.start(self.reviewer)
        self.close_worker(review)
        def approve():
            return self.act('review', **review, deliverable_id=delivered['deliverable_id'],
                            policy_revision=1, verdict='pass', summary='checked')
        check(approve)
        approve()
        check(lambda: self.act('finish'))
        self.assertEqual(self.act('finish')['phase'], 'completed')

    def test_delivery_preview_boundaries_and_concurrent_edit(self):
        folder = self.root / 'src'
        folder.mkdir()
        contents = {'exact': b'x' * (256 * 1024), 'large': b'x' * (256 * 1024 + 1),
                    'binary': b'\x00\xff', 'crlf': b'line\r\n'}
        for name, data in contents.items():
            (folder / name).write_bytes(data)
        assignment = self.start(self.impl)
        self.close_worker(assignment)
        delivery = self.submit(assignment, files=['src/' + name for name in (*contents, 'deleted')])

        def preview(name):
            return self.call('preview-file', deliverable_id=delivery['deliverable_id'], path='src/' + name)
        self.assertEqual(preview('exact')['content'], contents['exact'].decode())
        self.assertEqual(preview('crlf')['content'], 'line\r\n')
        for name, notice in [('large', '较大'), ('binary', '非文本'), ('deleted', '删除')]:
            self.assertIn(notice, preview(name)['notice'])
        original = core.open_regular_at
        def replace(parent, name):
            fd = original(parent, name)
            if name == 'crlf':
                replacement = folder / 'replacement'
                replacement.write_bytes(contents['crlf'])
                replacement.replace(folder / name)
            return fd
        with patch.object(core, 'open_regular_at', replace):
            self.assertCode('INVALID_EVIDENCE', lambda: preview('crlf'))
        (folder / 'crlf').unlink()
        self.assertCode('STALE_DELIVERY', lambda: preview('crlf'))

    def test_two_hosts_real_artifact_and_timeline(self):
        src = self.root / "src"
        src.mkdir()
        (src / "file").write_text("v1", encoding='utf-8')
        ai = self.start(self.impl)
        self.close_worker(ai)
        delivered = self.submit(ai, files=["src/file"])
        preview = {"deliverable_id": delivered["deliverable_id"], "path": "src/file"}
        self.assertEqual(self.call("preview-file", preview)["content"], "v1")
        self.assertCode("NOT_FOUND", lambda: self.call("preview-file", preview, path="../other"))
        self.assertEqual("waiting_review", delivered["phase"])
        self.assertCode("INDEPENDENT_REVIEW_REQUIRED", lambda: self.act("dispatch", **self.impl))
        review = self.start(self.reviewer)
        self.close_worker(review)
        (src / "file").write_text("v2", encoding='utf-8')
        self.assertCode("STALE_DELIVERY", lambda: self.call("preview-file", preview))
        self.assertCode(
            "STALE_DELIVERY",
            lambda: self.act(
                "review",
                **review,
                deliverable_id=delivered["deliverable_id"],
                policy_revision=1,
                verdict="pass",
                summary="tests pass",
            ),
        )
        returned = self.act(
            "review",
            **review,
            deliverable_id=delivered["deliverable_id"],
            policy_revision=1,
            verdict="changes",
            summary="changed file",
        )
        self.assertEqual("changes_requested", returned["phase"])
        self.act("archive", reason="file")
        self.assertEqual(self.act("restore", reason="continue")["next_actor"], returned["next_actor"])
        ai2 = self.start(self.impl)
        self.close_worker(ai2)
        delivered = self.submit(ai2, files=["src/file"])
        ar2 = self.start(self.reviewer)
        self.close_worker(ar2)
        self.act(
            "review",
            **ar2,
            deliverable_id=delivered["deliverable_id"],
            policy_revision=1,
            verdict="pass",
            summary="verified v2",
        )
        self.assertEqual("completed", self.act("finish")["phase"])
        items = self.call("events")["items"]
        self.assertEqual(2, len([i for i in items if i["type"] == "task.delivered"]))
        dispatch = next(i for i in items if i["type"] == "attempt.dispatched")
        self.assertEqual(self.owner, dispatch["actor_role_id"])
        self.assertEqual(self.binding, dispatch["binding_id"])
        self.assertEqual(items[-1]["seq"], self.call("events", after=items[-2]["seq"])["next_cursor"])
        self.act("archive", reason="done")
        self.assertEqual("completed", self.act("restore", reason="reopen record")["phase"])

    def test_contract_restore_preserves_actor_and_replay(self):
        def restore(phase, role):
            self.act("archive", reason="archive")
            args = dict(expected_version=self.call("get")["revision"], reason="restore", request_id=phase)
            restored = self.call("restore", args)
            self.assertEqual(self.call("restore", args), restored)
            self.assertEqual(restored["phase"], phase)
            self.assertEqual((restored["next_actor"] or {}).get("id"), role)
            with closing(sqlite3.connect(self.ws.path)) as db, db:
                self.assertEqual(db.execute("SELECT next_role_id,previous_phase,previous_next_role FROM tasks "
                                            "WHERE task_id=?", (self.task["task_id"],)).fetchone(), (role, None, None))
            return restored

        impl = self.start(self.impl)
        self.close_worker(impl)
        delivery = self.submit(impl)
        review = self.start(self.reviewer)
        self.close_worker(review)
        self.act("review", **review, deliverable_id=delivery["deliverable_id"], policy_revision=1,
                 verdict="pass", summary="ready")
        restored = restore("waiting_acceptance", None)
        self.assertEqual(restored["next_actor"]["kind"], "user")
        self.assertIn(restored["task_id"], [r["task_id"] for r in self.call("list", attention="mine")["items"]])
        self.act("finish")
        restore("completed", None)
        events = self.call("events")["items"]
        self.assertEqual(sum(e["type"] == "task.restored" for e in events), 2)

    def test_contract_restore_no_history_and_cancelled(self):
        with closing(sqlite3.connect(self.ws.path)) as db, db:
            db.execute("UPDATE tasks SET phase='archived',next_role_id=NULL WHERE task_id=?", (self.task["task_id"],))
        restored = self.act("restore", reason="legacy record")
        self.assertEqual((restored["phase"], restored["next_actor"]["id"]), ("todo", self.owner))
        self.act("cancel", reason="stop")
        self.act("archive", reason="file")
        self.assertIsNone(self.act("restore", reason="reopen")["next_actor"])

    def test_human_return_after_review_requires_redelivery_and_fresh_review(self):
        def deliver_and_review():
            impl = self.start(self.impl)
            self.close_worker(impl)
            delivery = self.submit(impl)
            reviewer = self.start(self.reviewer)
            self.close_worker(reviewer)
            self.act(
                "review", **reviewer, deliverable_id=delivery["deliverable_id"],
                policy_revision=1, verdict="pass", summary="Reviewer verified the result",
            )
            return delivery["deliverable_id"], reviewer

        first, reviewer = deliver_and_review()
        ready = self.call("get")
        self.assertEqual("waiting_acceptance", ready["phase"])
        self.assertEqual(reviewer["attempt_id"], ready["display_attempt"]["attempt_id"])
        decision = dict(deliverable_id=first, reason="Please cover the missing scenario")
        for params, code in (
            ({"binding_id": self.binding}, "HUMAN_ACCEPTANCE_REQUIRED"),
            ({"actor_role_id": self.owner}, "HUMAN_ACCEPTANCE_REQUIRED"),
            ({"expected_version": ready["revision"] - 1}, "VERSION_CONFLICT"),
            ({"deliverable_id": "different"}, "STALE_DELIVERY"),
            ({"deliverable_id": None}, "INVALID_INPUT"),
            ({"reason": " \t "}, "INVALID_INPUT"),
        ):
            with self.subTest(params=params):
                self.assertCode(code, lambda: self.act("request-changes", **(decision | params)))
        returned = self.act("request-changes", **decision, request_id="return-1")
        self.assertEqual("changes_requested", returned["phase"])
        self.assertEqual(decision["reason"], returned["summary"])
        self.assertEqual("task.changes_requested", returned["summary_event"]["type"])
        self.assertEqual(first, returned["latest_delivery"]["deliverable_id"])
        self.assertEqual(ready["attempts"], returned["attempts"])
        self.assertIsNone(returned["active_attempt_id"])
        self.assertEqual({"kind": "role", "id": self.impl["role_id"]}, returned["next_actor"])
        self.assertCode("INVALID_STATE", lambda: self.act("finish", deliverable_id=first))

        second, _ = deliver_and_review()
        self.assertNotEqual(first, second)
        self.assertEqual(returned, self.act("request-changes", **decision, request_id="return-1",
                                            expected_version=ready["revision"]))
        self.assertCode("VERSION_CONFLICT", lambda: self.act("finish", deliverable_id=first,
                                                                expected_version=ready["revision"]))
        self.assertCode("STALE_DELIVERY", lambda: self.act("finish", deliverable_id=first))
        signed = self.act("finish", deliverable_id=second)
        self.assertEqual("completed", signed["phase"])
        decisions = [e for e in self.call("events")["items"] if e["type"] in (
            "task.delivered", "task.reviewed", "task.changes_requested", "task.accepted",
        )]
        self.assertEqual([first, first, first, second, second, second],
                         [event["payload"]["deliverable_id"] for event in decisions])
        self.assertEqual(decision | {"next_role_id": self.impl["role_id"]}, decisions[2]["payload"])

    def test_task_display_tracks_the_attempt_and_current_role_profile(self):
        self.assertIsNone(self.call("get")["display_attempt"])
        impl = self.start(self.impl)
        self.close_worker(impl)
        delivery = self.submit(impl)
        self.assertEqual(self.owner, delivery["next_actor"]["id"])
        self.assertEqual(impl["session_id"], delivery["display_attempt"]["session_id"])
        reviewer = self.start(self.reviewer)
        role = self.ws.call("role.update", {"project_id": self.pid, "role_id": reviewer["role_id"],
                                            "display_name": "Release reviewer", "avatar_id": "moon"})
        listed = self.call("list")["items"][0]["display_attempt"]
        self.assertEqual({**reviewer, "stage": "review", "role_name": role["display_name"],
                          "avatar_id": role["avatar_id"]}, listed)
        self.close_worker(reviewer)
        self.act("review", **reviewer, deliverable_id=delivery["deliverable_id"], policy_revision=1,
                 verdict="pass", summary="Verified")
        self.ws.call("role.archive", {"project_id": self.pid, "role_id": reviewer["role_id"]})
        self.assertEqual(listed, self.call("get")["display_attempt"])
        self.ws.call("role.archive", {"project_id": self.pid, "role_id": impl["role_id"]})
        returned = self.act("request-changes", deliverable_id=delivery["deliverable_id"], reason="Revise")
        self.assertEqual({"kind": "role", "id": self.owner}, returned["next_actor"])
        self.assertEqual(listed, returned["display_attempt"])

    def test_attention_filter_precedes_pagination(self):
        impl = self.start(self.impl)
        working = self.act("progress", **impl, policy_revision=1, summary="Waiting for evidence",
                           context={"blockers": ["Missing a trace"]})
        working_id = working["task_id"]

        older_reviews = []
        for n in range(2):
            self.task = self.ws.call("task.create", {"project_id": self.pid, "title": f"Review {n}",
                                                     "workflow": "independent_review",
                                                     "accountable_role_id": self.owner})
            worker = self.start(self.worker("codex", "implementer", f"review-item-{n}"))
            self.close_worker(worker)
            older_reviews.append(self.submit(worker)["task_id"])

        for n in range(101):
            self.ws.call("task.create", {"project_id": self.pid, "title": f"New task {n}",
                                         "accountable_role_id": self.owner})

        normal = self.call("list")
        self.assertEqual(100, normal["next_cursor"])
        self.assertFalse(set(older_reviews) & {t["task_id"] for t in normal["items"]})
        page = self.call("list", attention="review", limit=1)
        self.assertEqual(older_reviews[-1], page["items"][0]["task_id"])
        self.assertEqual(1, page["next_cursor"])
        page = self.call("list", attention="review", role_id=self.owner, phase="waiting_review",
                         limit=1, after=page["next_cursor"])
        self.assertEqual(older_reviews[0], page["items"][0]["task_id"])
        self.assertIsNone(page["next_cursor"])
        self.assertEqual(101, len(self.call("list", attention="handoff", phase="todo", limit=200)["items"]))
        for attention in ("working", "blocked"):
            self.assertEqual([working_id], [t["task_id"] for t in self.call("list", attention=attention)["items"]])
        self.call("observe", impl, task_id=working_id, type="attempt.unknown", source_event_key="timeout")
        self.assertEqual([working_id], [t["task_id"] for t in self.call("list", attention="verify")["items"]])
        self.assertCode("INVALID_INPUT", lambda: self.call("list", attention="unsupported"))

    def test_event_revision_and_sources_across_bindings_and_legacy_events(self):
        alternate = self.ws.call("binding.bind", {"project_id": self.pid, "role_id": self.owner,
                                                   "source": "cli:coordinator"})["binding_id"]
        paused = self.act("pause", reason="Read the latest scope", binding_id=self.binding)
        resumed = self.act("resume", reason="Scope read", binding_id=alternate)
        changed = self.act("policy", goal="Verify updated scope", binding_id=self.binding)
        events = self.call("events")["items"]
        self.assertEqual([1, paused["revision"], resumed["revision"], changed["revision"]],
                         [e["revision"] for e in events])
        self.assertEqual([None, "app:test", "cli:coordinator", "app:test"],
                         [e["binding_source"] for e in events])
        self.assertEqual(self.owner, events[2]["actor_role_id"])
        self.assertEqual(alternate, events[2]["binding_id"])
        with closing(sqlite3.connect(self.ws.path)) as db, db:
            db.execute("UPDATE events SET payload_json=? WHERE seq=?",
                       (json.dumps(events[1]["payload"]), events[1]["seq"]))
        classic = self.call("events")["items"][1]
        self.assertIsNone(classic["revision"])
        self.assertEqual("app:test", classic["binding_source"])
        self.assertEqual(events[1]["payload"], classic["payload"])

    def test_policy_update_during_pause_restores_the_correct_actor(self):
        impl = self.start(self.impl)
        self.close_worker(impl)
        self.submit(impl)
        reviewer = self.start(self.reviewer)
        paused = self.act("pause", reason="Waiting on a clarification", next_role_id=self.impl["role_id"])
        changed = self.act("policy", goal="Include the newly required case")
        self.assertEqual("paused", changed["phase"])
        self.assertEqual(paused["next_actor"], changed["next_actor"])
        self.assertEqual("needs_reconcile", changed["previous_phase"])
        resumed = self.act("resume", reason="Received clarification")
        self.assertEqual("needs_reconcile", resumed["phase"])
        self.assertEqual({"kind": "role", "id": self.owner}, resumed["next_actor"])
        self.assertEqual(reviewer["attempt_id"], resumed["display_attempt"]["attempt_id"])
        stopped = self.close_worker(reviewer)
        self.assertEqual("changes_requested", stopped["phase"])
        self.assertEqual({"kind": "role", "id": self.owner}, stopped["next_actor"])

    def test_expected_version_receipt_order_and_reconciliation(self):
        rev = self.task["revision"]
        d = self.act("dispatch", **self.impl, request_id="one", expected_version=rev)
        self.assertEqual(d, self.act("dispatch", **self.impl, request_id="one", expected_version=rev))
        self.assertCode("VERSION_CONFLICT", lambda: self.act("pause", expected_version=rev, reason="wait"))
        a = {**self.impl, "attempt_id": d["attempt_id"]}
        self.call("observe", a, type="attempt.unknown", source_event_key="timeout")
        self.act("reconcile", reason="verified never started", disposition="not_started")
        b = self.start(self.impl)
        old = self.close_worker(a)
        self.assertFalse(old["applied"])
        self.assertEqual(b["attempt_id"], old["active_attempt_id"])
        self.assertEqual("running", old["active_attempt"]["status"])
        self.assertTrue(self.close_worker(a)["duplicate"])
        self.act("cancel", reason="user cancelled")
        self.assertEqual("cancelling", self.call("get")["phase"])
        self.assertEqual("cancelled", self.close_worker(b)["phase"])

    def test_recovery_scope_sources_and_compaction(self):
        a = self.start(self.impl)
        args = {**a, "trigger": "auto"}
        self.call("settings", threshold=2)
        self.assertFalse(self.call("compact", args, source_event_key="a")["warning"])
        self.assertTrue(self.call("compact", args, source_event_key="b")["warning"])
        self.assertTrue(self.call("compact", args, source_event_key="b")["duplicate"])
        self.assertFalse(self.call("compact", args, source_event_key="c")["warning"])
        self.assertFalse(self.call("compact", args)["counted"])
        self.assertEqual("partial", self.call("get")["compactions"][0]["observation"])
        with patch.dict(os.environ, {"CREW_ATTEMPT_ID": a["attempt_id"]}):
            payload = self.ws.receive(
                str(self.root), "codex", {"hook_event_name": "SessionStart", "session_id": "impl-native"}
            )
        self.assertIn(a["attempt_id"], payload["hookSpecificOutput"]["additionalContext"])
        (self.root / "AGENTS.md").write_text("Use src/only", encoding='utf-8')
        self.assertTrue(self.call("recover", a)["rule_sources_changed"])
        self.assertCode("STALE_POLICY", lambda: self.submit(a))
        self.act("policy", scope={"allowed_paths": ["src/only"]}, reason="user narrowed scope")
        self.assertCode(
            "STALE_POLICY",
            lambda: self.act("deliver", **a, policy_revision=1, summary="done", evidence=["exit 0"]),
        )
        self.assertCode("STALE_POLICY", lambda: self.submit(a))
        self.ws.receive(str(self.root), "codex", {"hook_event_name": "SessionStart", "session_id": "impl-native"})
        self.assertCode("OUTSIDE_SCOPE", lambda: self.submit(a, files=["src/else"]))
        self.assertIsNone(self.call("get")["compactions"][0]["confirmed_policy_revision"])
        self.close_worker(a)
        self.assertEqual("waiting_review", self.submit(a)["phase"])

    def test_host_recovers_on_next_prompt_and_blocks_late_worker_edits(self):
        a = self.start(self.impl)

        def hook(name, **data):
            return self.ws.receive(
                str(self.root), "codex", {"hook_event_name": name, "session_id": "impl-native", **data}
            )

        def patch_event(path):
            return hook(
                "PreToolUse",
                tool_name="apply_patch",
                tool_input={"patch": "*** Begin Patch\n*** Add File: " + path + "\n+x\n*** End Patch"},
            )

        with patch.dict(os.environ, {"CREW_ATTEMPT_ID": a["attempt_id"]}):
            first = hook("UserPromptSubmit")["hookSpecificOutput"]["additionalContext"]
            self.assertIn("allowed_paths", first)
            self.assertNotIn(
                "allowed_paths", hook("UserPromptSubmit")["hookSpecificOutput"]["additionalContext"]
            )
            hook("PostCompact", event_id="native-event", trigger="manual")
            self.assertIn(
                "allowed_paths", hook("UserPromptSubmit")["hookSpecificOutput"]["additionalContext"]
            )
            self.assertCode("STALE_POLICY", lambda: self.submit(a))
            self.assertIn("allowed_paths", patch_event("src/new.txt")["hookSpecificOutput"]["additionalContext"])
            self.assertEqual({}, patch_event("src/new.txt"))
            self.assertEqual("deny", patch_event("other/new.txt")["hookSpecificOutput"]["permissionDecision"])
            self.close_worker(a)
            self.submit(a)
            self.assertEqual("deny", patch_event("src/new.txt")["hookSpecificOutput"]["permissionDecision"])
        self.assertEqual({}, patch_event("src/new.txt"))

    def test_codex_native_apply_patch_command_checks_every_path(self):
        assignment = self.start(self.impl)
        target = "src/receipt.txt"
        self.act("policy", scope={"allowed_paths": [target]}, reason="authorize one file")
        (self.root / "src").mkdir()
        make_link(self.root / "src" / "escape", self.root, directory=True)

        def receive(tool_input, cwd=self.root):
            return self.ws.receive(str(self.root), "codex", {
                "hook_event_name": "PreToolUse", "session_id": "impl-native", "cwd": str(cwd),
                "tool_name": "apply_patch", "tool_input": tool_input,
            })

        def command(body):
            return {"command": f"*** Begin Patch\n{body}\n*** End Patch"}

        with patch.dict(os.environ, {"CREW_ATTEMPT_ID": assignment["attempt_id"]}):
            self.call("recover", assignment)
            for path in (target, self.root / target):
                with self.subTest(path=path):
                    self.assertEqual({}, receive(command(f"*** Add File: {path}\n+receipt")))
            self.assertEqual({}, receive(command(
                f"*** Update File: {target}\n@@\n *** Add File: src/other.txt\n-old\n+new"
            )))
            for body in (
                "*** Add File: src/other.txt\n+x",
                f"*** Add File: {target}\n+x\n  *** Add File: src/other.txt\n+y",
                f"*** Update File: {target}\n*** Move to: src/other.txt",
                f"*** Update File: src/other.txt\n*** Move to: {target}",
                "*** Add File: src/escape/receipt.txt\n+x",
                "*** Delete File: src/../other.txt",
                f"*** Delete File: {target}\x1c",
                f"*** Environment ID: other\n*** Add File: {target}\n+x",
            ):
                with self.subTest(body=body):
                    self.assertEqual("deny", receive(command(body))["hookSpecificOutput"]["permissionDecision"])
            valid = command(f"*** Add File: {target}\n+receipt")
            for unknown in ({"command": ["apply_patch", valid["command"]]}, {"other": valid["command"]},
                            {"patch": valid["command"], "command": "unknown"}, {"command": "unknown"}):
                with self.subTest(unknown=unknown):
                    self.assertEqual("deny", receive(unknown)["hookSpecificOutput"]["permissionDecision"])
            self.assertEqual("deny", receive(valid, self.root / "src")["hookSpecificOutput"]["permissionDecision"])

    def test_codex_compaction_uses_completed_items_and_warns_once(self):
        sessions = self.root / "codex" / "sessions"
        sessions.mkdir(parents=True)
        worker = self.worker("codex", "implementer", "codex-native", profile="test", profile_dir=str(sessions.parent))
        assignment = self.start(worker)
        self.call("settings", threshold=1)
        transcript = sessions / "rollout.jsonl"
        transcript.write_text(json.dumps({"type": "session_meta", "payload": {"id": "codex-native"}}) + "\n", encoding='utf-8')

        def append_item(item_id, *, turn="compact-turn", thread="codex-native", event_type="item_completed"):
            record = {
                "type": "event_msg",
                "payload": {
                    "type": event_type,
                    "thread_id": thread,
                    "turn_id": turn,
                    "item": {"type": "ContextCompaction", "id": item_id},
                },
            }
            with transcript.open("a", encoding="utf-8") as file:
                print(json.dumps(record), file=file)

        def hook(name, **data):
            return self.ws.receive(str(self.root), "codex", {
                "hook_event_name": name, "session_id": "codex-native", **data,
            })

        append_item("started", event_type="item_started")
        append_item("other-turn", turn="other")
        append_item("other-thread", thread="other")
        append_item("first")
        notification = {"turn_id": "compact-turn", "transcript_path": str(transcript), "trigger": "auto"}
        self.assertIn("Crew observed 1 context compactions", hook("PostCompact", **notification)["systemMessage"])
        self.act("policy", scope={"allowed_paths": ["src/only"]}, reason="scope updated during task")
        packet = hook("SessionStart", source="compact")["hookSpecificOutput"]["additionalContext"]
        self.assertIn('"policy_revision":2', packet)
        self.assertIn('"allowed_paths":["src/only"]', packet)
        self.assertEqual({}, hook("PostCompact", **notification))
        self.assertNotIn("allowed_paths", hook("UserPromptSubmit")["hookSpecificOutput"]["additionalContext"])
        append_item("second")
        self.assertEqual({}, hook("PostCompact", **notification))
        self.assertIn("allowed_paths", hook("UserPromptSubmit")["hookSpecificOutput"]["additionalContext"])

        info = self.call("get")["compactions"][0]
        self.assertEqual((2, 2, "observed", 0), (
            info["observed_count"], info["task_count"], info["observation"], info["unkeyed_callbacks"],
        ))
        self.assertEqual("auto", info["trigger"])
        self.assertTrue(info["at"])
        self.assertTrue(info["needs_recovery"])
        events = self.call("events")["items"]
        compactions = [e for e in events if e["type"] == "context.compacted"]
        self.assertEqual(["codex:context_compaction:first", "codex:context_compaction:second"],
                         [e["payload"]["source_event_key"] for e in compactions])
        self.assertTrue(all(e["attempt_id"] == assignment["attempt_id"] for e in compactions))
        warnings = [e for e in events if e["type"] == "context.compaction_warning"]
        self.assertEqual(1, len(warnings))
        self.assertTrue(warnings[0]["payload"]["warned"])
        self.assertTrue(any(e["type"] == "recovery.offered" and e["payload"]["boundary"] == "compact"
                            for e in events))

    def test_codex_compaction_with_untrusted_rollout_has_unknown_count(self):
        sessions = self.root / "codex" / "sessions"
        sessions.mkdir(parents=True)
        worker = self.worker("codex", "implementer", "codex-native", profile="test", profile_dir=str(sessions.parent))
        self.start(worker)
        record = {"type": "event_msg", "payload": {
            "type": "item_completed", "thread_id": "codex-native", "turn_id": "turn",
            "item": {"type": "ContextCompaction", "id": "item"},
        }}
        outside = self.root / "outside.jsonl"
        outside.write_text(json.dumps({"type": "session_meta", "payload": {"id": "codex-native"}}) +
                           "\n" + json.dumps(record) + "\n", encoding='utf-8')
        linked = sessions / "linked.jsonl"
        mismatched = sessions / "mismatched.jsonl"
        mismatched.write_text(json.dumps({"type": "session_meta", "payload": {"id": "other"}}) +
                              "\n" + json.dumps(record) + "\n", encoding='utf-8')
        for transcript in (outside, mismatched, linked):
            with self.subTest(transcript=transcript.name):
                if transcript == linked:
                    make_link(linked, outside)
                result = self.ws.receive(str(self.root), "codex", {
                    "hook_event_name": "PostCompact", "session_id": "codex-native",
                    "turn_id": "turn", "transcript_path": str(transcript), "trigger": "manual",
                })
                self.assertEqual({}, result)
        info = self.call("get")["compactions"][0]
        self.assertIsNone(info["observed_count"])
        self.assertIsNone(info["trigger"])
        self.assertIsNone(info["at"])
        self.assertTrue(info["needs_recovery"])
        self.assertEqual("partial", info["observation"])
        self.assertFalse(info["warned"])

    def test_simple_and_consultation_can_finish_on_delivery(self):
        for mode, expected in (
            ("simple", "completed"),
            ("consultation", "completed"),
            ("human", "waiting_acceptance"),
        ):
            p = {"project_id": self.pid, "title": mode, "workflow": "simple" if mode == "human" else mode}
            if mode == "human":
                p["acceptance_mode"] = "human"
            self.task = self.ws.call("task.create", p)
            w = self.worker("codex", "implementer", mode + "-session")
            a = self.start(w)
            self.close_worker(a)
            self.assertEqual(expected, self.submit(a)["phase"])

    def test_large_scope_requires_fetch_after_compaction(self):
        a = self.start(self.impl)
        self.act("policy", scope={"notes": "字" * 2400})
        self.assertCode("STALE_POLICY", lambda: self.submit(a))
        packet = self.call("recover", a)
        self.assertEqual(2400, len(packet["scope"]["notes"]))
        with patch.dict(os.environ, {"CREW_ATTEMPT_ID": a["attempt_id"]}):
            offer = self.ws.receive(
                str(self.root), "codex", {"hook_event_name": "SessionStart", "session_id": "impl-native"}
            )
            text = offer["hookSpecificOutput"]["additionalContext"]
            self.assertIn("read_full_before_continuing", text)
            self.assertIn(str(Path(__file__).resolve().parents[1] / "bin" / "crew"), text)
            self.assertNotIn("字", text)
            self.assertCode("STALE_POLICY", lambda: self.submit(a))
            self.call("recover", a)
        self.call("compact", a, source_event_key="compact-1")
        self.assertCode("STALE_POLICY", lambda: self.submit(a))
        self.call("recover", a)
        self.assertCode("STALE_POLICY", lambda: self.submit(a))
        with patch.dict(os.environ, {"CREW_ATTEMPT_ID": a["attempt_id"]}):
            pre = self.ws.receive(str(self.root), "codex", {
                "hook_event_name": "PreToolUse", "session_id": "impl-native", "tool_name": "apply_patch",
            })
            self.assertEqual("deny", pre["hookSpecificOutput"]["permissionDecision"])
            self.call("recover", a)
        self.assertEqual("waiting_review", self.submit(a)["phase"])

    def test_manual_compaction_and_review_recovery_are_scoped_to_the_current_attempt(self):
        impl = self.start(self.impl)
        self.call("settings", threshold=1)
        self.close_worker(impl)
        delivery = self.submit(impl)
        a = self.start(self.reviewer)
        review = dict(a, policy_revision=1, deliverable_id=delivery["deliverable_id"],
                      verdict="pass", summary="reviewed")

        def info():
            return next(c for c in self.call("get")["compactions"] if c["session_id"] == a["session_id"])

        initial = info()
        self.assertIsNone(initial["observed_count"])
        self.assertIsNone(initial["offered_revision"])
        self.assertIsNone(initial["fetched_revision"])
        self.assertIsNone(initial["confirmed_policy_revision"])
        self.assertFalse(initial["needs_recovery"])
        command = dict(a, trigger="manual", source_event_key="manual-compact")
        observed = self.call("compact", command)["compaction"]
        self.assertEqual((a["attempt_id"], 1, "manual", True),
                         (observed["attempt_id"], observed["task_count"], observed["trigger"], observed["needs_recovery"]))
        self.assertTrue(observed["at"])
        self.call("recover", a, binding_id=self.binding)
        self.call("recover", a)
        self.assertEqual(observed, info())
        self.assertCode("STALE_POLICY", lambda: self.act("review", **review))

        binding = self.ws.call("binding.bind", {
            "project_id": self.pid, "role_id": a["role_id"], "session_id": a["session_id"],
            "source": "manual:review-session",
        })["binding_id"]
        self.call("recover", a, binding_id=binding)
        self.assertTrue(self.call("compact", command)["duplicate"])
        self.assertEqual(1, info()["fetched_revision"])
        self.assertFalse(info()["needs_recovery"])
        self.act("progress", **a, policy_revision=1, summary="Review checked")
        self.assertEqual(1, info()["confirmed_policy_revision"])
        self.assertEqual("waiting_acceptance", self.act("review", **review)["phase"])
        self.assertIsNone(info()["attempt_id"])
        self.assertIsNone(info()["confirmed_policy_revision"])
        self.assertEqual(1, info()["observed_count"])

    def test_compaction_projection_requires_an_observation_before_showing_zero(self):
        a = self.start(self.impl)
        view = lambda: self.call("get")["compactions"][0]
        self.assertIsNone(view()["observed_count"])
        with closing(sqlite3.connect(self.ws.path)) as db, db:
            db.execute("INSERT INTO compact_observation VALUES(?,0,?)", (a["session_id"], "2026-10-01T00:00:00Z"))
        info = view()
        self.assertEqual(("observed", 0, 0), (info["observation"], info["observed_count"], info["task_count"]))
        self.assertIsNone(info["trigger"])
        self.assertIsNone(info["at"])

    def test_milestone_persists_through_recovery_and_cannot_change_policy(self):
        a = self.start(self.impl)
        update = dict(a, policy_revision=1, summary="fixture verified", evidence=["check exited 0"])
        record = self.act("progress", **update, context={"next": "review diff", "blockers": []})
        self.assertEqual(1, record["policy_revision"])
        self.assertEqual("task.progress", record["summary_event"]["type"])
        self.assertEqual(["review diff"], self.call("recover", a)["context"]["next"])
        self.assertCode("INVALID_INPUT", lambda: self.act("progress", **update, context={"scope": {}}))
        self.assertEqual(record["revision"], self.call("get")["revision"])

    def test_previous_implementer_cannot_approve_later_delivery(self):
        a = self.start(self.impl)
        self.close_worker(a)
        first = self.submit(a)
        ar = self.start(self.reviewer)
        self.close_worker(ar)
        self.act(
            "review",
            **ar,
            policy_revision=1,
            deliverable_id=first["deliverable_id"],
            verdict="changes",
            summary="revise",
        )
        next_impl = self.worker("codex", "implementer", "second-native")
        new = self.start(next_impl)
        self.close_worker(new)
        self.submit(new)
        self.assertCode("INDEPENDENT_REVIEW_REQUIRED", lambda: self.act("dispatch", **self.impl))

    def test_parallel_writes_only_apply_once(self):
        from concurrent.futures import ThreadPoolExecutor

        old = self.call("get")["revision"]

        def pause(number):
            try:
                return self.act(
                    "pause", reason="wait", expected_version=old, request_id="pause-" + str(number)
                )["phase"]
            except WorkspaceError as exc:
                return exc.code

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(pause, (1, 2)))
        self.assertCountEqual(["paused", "VERSION_CONFLICT"], results)
        self.assertEqual(1, sum(e["type"] == "task.pause" for e in self.call("events")["items"]))

    def test_binding_identity_and_project_boundaries(self):
        other = tempfile.TemporaryDirectory()
        self.addCleanup(other.cleanup)
        foreign = Path(other.name).resolve()
        pid = self.ws.call("project.register", {"path": str(foreign)})["project_id"]
        self.assertCode(
            "NOT_FOUND",
            lambda: self.ws.call("task.get", {"project_id": pid, "task_id": self.task["task_id"]}),
        )
        self.assertCode(
            "STALE_ASSIGNMENT",
            lambda: self.act(
                "dispatch", **self.impl, binding_id=self.binding, actor_role_id=self.impl["role_id"]
            ),
        )
        a = self.start(self.impl)
        self.assertCode(
            "STALE_ASSIGNMENT",
            lambda: self.act(
                "deliver", **a, binding_id=self.binding, policy_revision=1, evidence=["x"], summary="x"
            ),
        )
        self.assertEqual("working", self.call("get")["phase"])
        self.assertEqual(1, len(self.call("get")["attempts"]))


if __name__ == "__main__":
    unittest.main()
