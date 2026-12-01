"""Local, on-demand dashboard for the Crew workspace."""
from __future__ import annotations

import hmac
import json
import secrets
import sys
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode, urlsplit


_STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
}
_COMMANDS = frozenset("""
project.list project.register role.list role.get role.create role.update role.names
role.avatars role.prompt role.join runtime.list runtime.register runtime.probe route.list route.explain route.bind route.update route.init
session.list session.bind session.open session.start session.rebind
session.ticket-status session.ticket-list session.ticket-cancel session.ticket-wake session.ticket-reconcile
binding.bind binding.list task.create task.get
task.list task.events task.preview-file task.dispatch task.progress task.deliver task.review task.finish task.request-changes task.pause
task.resume task.cancel task.reconcile task.recover task.policy task.settings
workspace.status workspace.activate
""".split())
_MAX_BODY = 128 * 1024


class _Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def log_message(self, *_):
        # Requests and launch credentials stay out of terminal logs.
        pass

    def _send(self, status, data, content_type="application/json; charset=utf-8"):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; "
                         "base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(data)

    def _fault(self, status, code, message, details=None):
        error = {"code": code, "message": message}
        if details is not None:
            error["details"] = details
        self._send(status, {"ok": False, "error": error})

    def _local(self):
        return self.headers.get_all("Host") == [self.server.authority]

    def do_GET(self):
        if not self._local():
            return self._fault(403, "INVALID_HOST", "此地址无法访问本机管台")
        path = urlsplit(self.path).path
        entry = _STATIC.get(path)
        if entry is None:
            return self._fault(404, "NOT_FOUND", "页面不存在")
        name, content_type = entry
        self._send(200, Path(__file__).with_name(name).read_bytes(), content_type)

    def do_POST(self):
        if self.path != "/api":
            return self._fault(404, "NOT_FOUND", "接口不存在")
        if not self._local() or self.headers.get_all("Origin") != [self.server.origin]:
            return self._fault(403, "INVALID_ORIGIN", "只接受来自此管台的请求")
        supplied = self.headers.get("Authorization", "").encode()
        if not hmac.compare_digest(supplied, self.server.authorization):
            return self._fault(401, "UNAUTHENTICATED", "请使用当前终端显示的管台入口重新打开")
        if self.headers.get_content_type() != "application/json":
            return self._fault(415, "INVALID_CONTENT_TYPE", "需要 JSON 请求")
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdecimal():
                raise ValueError
            length = int(lengths[0])
            if length > _MAX_BODY:
                return self._fault(413, "REQUEST_TOO_LARGE", "请求内容过长")
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError
            command, params = payload.get("command"), payload.get("params", {})
            if not isinstance(command, str) or not isinstance(params, dict):
                raise ValueError
        except (ValueError, RecursionError):
            return self._fault(400, "INVALID_REQUEST", "请求格式无效")
        if command not in _COMMANDS:
            return self._fault(404, "UNKNOWN_COMMAND", "此管台不支持该操作")
        if command == "session.open" and params.get("execute") is True:
            params["terminal"] = "desktop"
        try:
            result = self.server.workspace.call(command, params)
        except self.server.domain_error as exc:
            status = {
                "VERSION_CONFLICT": 409,
                "STALE_ASSIGNMENT": 409,
                "NOT_FOUND": 404,
                "AMBIGUOUS_TARGET": 409,
                "WORKSPACE_RUNTIME_BUSY": 409,
                "REQUEST_CONFLICT": 409,
            }.get(exc.code, 400)
            return self._fault(status, exc.code, str(exc), getattr(exc, "details", None))
        except Exception:
            return self._fault(500, "INTERNAL_ERROR", "本机服务未完成本次请求")
        self._send(200, {"ok": True, "result": result})


def create_server(workspace, *, port=0, domain_error=None):
    """Bind on loopback and issue a fresh credential for this server only."""
    if domain_error is None:
        from ..workspace_base import WorkspaceError
        domain_error = WorkspaceError
    server = ThreadingHTTPServer(("127.0.0.1", port), _Handler)
    server.authority = f"127.0.0.1:{server.server_port}"
    server.origin = f"http://{server.authority}"
    server.token = secrets.token_urlsafe(32)
    server.authorization = ("Bearer " + server.token).encode("ascii")
    server.workspace = workspace
    server.domain_error = domain_error
    return server


def serve(project_id=None, *, workspace=None, port=0, open_browser=True):
    if workspace is None:
        from ..workspace import Workspace
        workspace = Workspace()
    with create_server(workspace, port=port) as server:
        fields = {"token": server.token}
        if project_id:
            fields["project"] = project_id
        else:
            fields["directory"] = str(Path.cwd())
        url = server.origin + "/#" + urlencode(fields)
        print(url, file=sys.stderr, flush=True)
        if open_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
