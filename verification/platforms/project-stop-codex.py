#!/usr/bin/python3
"""Controlled upstream processes for the installed project workbench."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

evidence = Path("/evidence")
scenario = {"project-handoff": "D036", "project-recovery": "D035", "project-timeline": "D030",
            "channel-disable": "Channel"}.get(os.environ.get("CHECK_MODE"), "D037")
if scenario == "Channel":
    sys.path.insert(0, "/checks")
    import channel_providers
model = "offline-" + scenario.lower()
args = sys.argv[1:]


def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def audit(value):
    with (evidence / "upstream.jsonl").open("a") as f:
        f.write(json.dumps(value, ensure_ascii=False) + "\n")


def probe():
    replies = {"initialize": {"userAgent": model},
               "account/read": {"account": {"type": "chatgpt"}},
               "account/rateLimits/read": {"rateLimits": {"planType": "fixture"}},
               "model/list": {"data": [{"id": model}], "nextCursor": None}}
    if scenario == "Channel":
        replies["modelProvider/list"] = {"data": json.loads(channel_providers.catalogs.read_text())}
    for line in sys.stdin:
        req = json.loads(line)
        if "id" in req:
            emit({"id": req["id"], "result": replies[req["method"]]})


def task():
    dest = Path(args[args.index("-o") + 1])
    prompt = sys.stdin.read()
    run = dest.parent.name
    role = next((k for k in ("A", "B") if scenario + "-task-" + k in prompt), None)
    session = "fixture-" + run
    history = None
    if role == "A" and scenario == "D036" and os.environ.get("HANDOFF_HISTORY") == "present":
        # The isolated upstream records its own session before and after the actual task.
        now = datetime.now(timezone.utc)
        folder = Path.home() / ".codex/sessions" / now.strftime("%Y/%m/%d")
        folder.mkdir(parents=True, exist_ok=True)
        history = folder / (now.strftime("rollout-%Y-%m-%dT%H-%M-%S-") + session + ".jsonl")
        with history.open("x") as log:
            for kind, payload in (("session_meta", {"id": session, "cwd": os.getcwd()}),
                                  ("event_msg", {"type": "user_message", "message": prompt}),
                                  ("event_msg", {"type": "task_started"})):
                log.write(json.dumps({"type": kind, "payload": payload}) + "\n")
    emit({"type": "thread.started", "thread_id": session})
    if role:
        child = subprocess.Popen([sys.executable, __file__, "child", role])
        audit(dict(action="start", role=role, run=run, session=session, host=os.getppid(),
                   upstream=os.getpid(), child=child.pid, prompt=prompt))
        result = (channel_providers.upstream_output(args, run, prompt) if scenario == "Channel"
                  else scenario + "-delivery-" + role)
        if child.wait() != 0:
            sys.exit(1)
    else:
        roles = [dict(level=level, position=name, name=name, duty=scenario + " isolated check",
                      model=model, channel_id="channel-codex")
                 for level, name in [("coordinator", "Coordinator"), ("executor", "Worker A"), ("executor", "Worker B")]]
        result = json.dumps(dict(message=scenario + " team ready", work_mode=scenario, roles=roles))
    dest.write_text(result)
    if history:
        with history.open("a") as log:
            log.write(json.dumps({"type": "event_msg", "payload":
                                  {"type": "task_complete", "last_agent_message": result}}) + "\n")
        audit(dict(action="native_history", run=run, session=session, workspace=os.getcwd(),
                   sha256=hashlib.sha256(history.read_bytes()).hexdigest()))
    audit(dict(action="output", role=role, run=run))
    emit({"type": "turn.completed"})


if scenario in ("D036", "Channel"):
    audit(dict(action="invoke", args=args, pid=os.getpid(), time_ns=time.time_ns()))

if args == ["--version"]:
    print("codex " + model)
elif args in (["app-server", "--listen", "stdio://"],
              ["app-server", "--listen", "stdio://", "-c", 'model_provider="openai"']):
    probe()
elif len(args) == 2 and args[0] == "child" and args[1] in ("A", "B"):
    progress_sent = False
    for _ in range(2400):
        if args[1] == "A" and not progress_sent and (evidence / "progress-A").exists():
            emit({"type": "item.completed", "item": {"type": "agent_message", "text": "A observed progress"}})
            audit(dict(action="progress", role="A", time_ns=time.time_ns()))
            progress_sent = True
        if (evidence / ("release-" + args[1])).exists():
            break
        time.sleep(.1)
    else:
        sys.exit(1)
elif args[:1] == ["exec"] and args[-1:] == ["-"] and "-o" in args and (model in args or scenario == "Channel"):
    task()
else:
    sys.exit("Unsupported offline command: " + repr(args))
