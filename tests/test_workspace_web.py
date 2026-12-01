import http.client
import json
import threading
import unittest

from crew.web import create_server
from crew.workspace_base import WorkspaceError


class StubWorkspace:
    def __init__(self):
        self.calls = []

    def call(self, command, params):
        self.calls.append((command, params))
        if command == "task.get":
            raise WorkspaceError("NOT_FOUND", "Unknown task")
        if command == "role.update":
            raise WorkspaceError("VERSION_CONFLICT", "This role has changed")
        return {"items": [{"project_id": "p1", "name": "项目"}]}


class DashboardHTTPTests(unittest.TestCase):
    def setUp(self):
        self.workspace = StubWorkspace()
        self.server = create_server(self.workspace)
        self.worker = threading.Thread(target=self.server.serve_forever,
                                       kwargs={"poll_interval": 0.02}, daemon=True)
        self.worker.start()
        self.addCleanup(self.stop)

    def stop(self):
        self.server.shutdown()
        self.worker.join(timeout=2)
        self.server.server_close()

    def call(self, method, url, body=None, headers=None):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=2)
        try:
            conn.request(method, url, body=body, headers=headers or {})
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def post(self, command, params=None, **overrides):
        headers = {"Origin": self.server.origin, "Authorization": "Bearer " + self.server.token,
                   "Content-Type": "application/json"}
        headers.update(overrides)
        status, _, data = self.call("POST", "/api", json.dumps({
            "command": command, "params": params or {}}), headers)
        return status, json.loads(data)

    def test_offline_assets_and_browser_policy(self):
        for path in ("/", "/style.css", "/app.js"):
            status, headers, body = self.call("GET", path)
            self.assertEqual(status, 200)
            self.assertGreater(len(body), 100)
            self.assertNotIn(self.server.token.encode(), body)
            self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
            self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(self.call("GET", "/workspace.sqlite3")[0], 404)

    def test_request_requires_launch_credential_local_origin_and_host(self):
        for override in ({"Authorization": "Bearer invalid"}, {"Origin": "https://example.invalid"},
                         {"Host": "example.invalid"}):
            status, data = self.post("project.list", **override)
            self.assertIn(status, (401, 403))
            self.assertFalse(data["ok"])
        self.assertEqual(self.workspace.calls, [])

    def test_explicit_actions_reach_service_with_errors_preserved(self):
        status, data = self.post("project.list")
        self.assertEqual(status, 200)
        self.assertEqual(data["result"]["items"][0]["project_id"], "p1")
        self.assertEqual(self.post("task.get")[0], 404)
        code, body = self.post("role.update", {"role_id": "R", "expected_version": 1})
        self.assertEqual((code, body["error"]["code"]), (409, "VERSION_CONFLICT"))
        self.assertEqual(self.post("workspace.rollback")[0], 404)
        decision = dict(task_id="T", project_id="P", target="legacy_import", expected_version=2,
                        reason="Confirmed old host stopped", disposition="stopped")
        self.assertEqual(self.post("task.reconcile", decision)[0], 200)
        self.assertEqual(self.workspace.calls[-1], ("task.reconcile", decision))
        self.assertEqual(self.post("task.request-changes")[0], 200)
        self.assertEqual(self.post("task.preview-file")[0], 200)
        self.post("session.open", {"execute": True, "terminal": "current"})
        self.assertEqual(self.workspace.calls[-1][1]["terminal"], "desktop")

    def test_faulty_request_and_large_body_do_not_enter_service(self):
        headers = {"Origin": self.server.origin, "Authorization": "Bearer " + self.server.token,
                   "Content-Type": "application/json"}
        self.assertEqual(self.call("POST", "/api", "[]", headers)[0], 400)
        self.assertEqual(self.call("POST", "/api", " " * (128 * 1024 + 1), headers)[0], 413)
        self.assertEqual(self.workspace.calls, [])
