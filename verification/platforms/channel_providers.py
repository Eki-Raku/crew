"""Loopback-only provider catalogs and tasks for the two-channel GTK channel-disable check."""
from contextlib import ExitStack, contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import threading
import time
import urllib.request

out = Path("/evidence")
catalogs = out / "channel-providers.json"
providers = {"A": ("direct", "api"), "B": ("gateway", "relay")}


def audit(provider, path, status, **detail):
    with (out / "providers.jsonl").open("a") as log:
        log.write(json.dumps(dict(provider=provider, path=path, status=status, time_ns=time.time_ns(), **detail)) + "\n")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorized(self):
        return self.headers.get("Authorization") == "Bearer " + self.server.token

    def do_GET(self):
        status = 404 if self.path != "/v1/models" else 200 if self.authorized() else 401
        audit(self.server.provider, self.path, status)
        self.reply(status, {"data": [{"id": self.server.model}]} if status == 200 else {})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        role = self.server.role
        if (self.path != "/v1/responses" or not self.authorized() or body["model"] != self.server.model
                or "Channel-task-" + role not in body["input"]):
            audit(self.server.provider, self.path, "rejected")
            self.reply(403, {})
            return
        audit(self.server.provider, self.path, "started", model=body["model"], run=body["run"],
              prompt_sha256=hashlib.sha256(body["input"].encode()).hexdigest())
        while not (out / ("release-" + role)).exists():
            time.sleep(.1)
        self.reply(200, {"output_text": "Channel-delivery-" + role + ("-new" if "-new" in body["input"] else "")})
        audit(self.server.provider, self.path, "delivered", run=body["run"])


@contextmanager
def serve():
    specs = []
    with ExitStack() as stack:
        for role, (provider, _) in providers.items():
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            server.role, server.provider = role, provider
            server.model, server.token = "fixture-" + provider, secrets.token_hex(16)
            env_key = "CHANNEL_FIXTURE_" + provider.upper()
            os.environ[env_key] = server.token
            specs.append({"id": provider, "baseUrl": f"http://127.0.0.1:{server.server_port}/v1",
                          "settings": {"type": "customGateway", "auth": {"mode": "environmentVariable", "envKey": env_key}}})
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.server_close)
            stack.callback(server.shutdown)
        catalogs.write_text(json.dumps(specs))
        yield


def upstream_output(args, run, prompt):
    # Read the actual frozen provider arguments passed by the application.
    config = dict(args[i + 1].split("=", 1) for i, v in enumerate(args) if v == "-c")
    provider = json.loads(config["model_provider"])
    prefix = "model_providers." + provider + "."
    url = json.loads(config[prefix + "base_url"])
    env_key = json.loads(config[prefix + "env_key"])
    assert json.loads(config[prefix + "wire_api"]) == "responses"
    spec = next(p for p in json.loads(catalogs.read_text()) if p["id"] == provider)
    assert url == spec["baseUrl"] and env_key == spec["settings"]["auth"]["envKey"]
    body = json.dumps({"model": args[args.index("--model") + 1], "input": prompt, "run": run}).encode()
    request = urllib.request.Request(url + "/responses", data=body, headers={
        "Content-Type": "application/json", "Authorization": "Bearer " + os.environ[env_key]})
    with urllib.request.urlopen(request, timeout=180) as response:
        return json.load(response)["output_text"]
