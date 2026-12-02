#!/usr/bin/python3
"""Offline upstream for the installed project workbench. Only the B gate is released."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

evidence = Path("/evidence")
model = "offline-d037"
args = sys.argv[1:]


def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def audit(value):
    with (evidence / "upstream.jsonl").open("a") as f:
        f.write(json.dumps(value, ensure_ascii=False) + "\n")


def probe():
    replies = {"initialize": {"userAgent": "offline-d037"},
               "account/read": {"account": {"type": "chatgpt"}},
               "account/rateLimits/read": {"rateLimits": {"planType": "fixture"}},
               "model/list": {"data": [{"id": model}], "nextCursor": None}}
    for line in sys.stdin:
        req = json.loads(line)
        if "id" in req:
            emit({"id": req["id"], "result": replies[req["method"]]})


def task():
    dest = Path(args[args.index("-o") + 1])
    prompt = sys.stdin.read()
    run = dest.parent.name
    role = next((k for k in ("A", "B") if "D037-task-" + k in prompt), None)
    session = "fixture-" + run
    emit({"type": "thread.started", "thread_id": session})
    if role:
        child = subprocess.Popen([sys.executable, __file__, "child", role])
        audit(dict(action="start", role=role, run=run, session=session, host=os.getppid(),
                   upstream=os.getpid(), child=child.pid, prompt=prompt))
        if child.wait() != 0:
            sys.exit(1)
        result = "D037-delivery-" + role
    else:
        roles = [dict(level=level, position=name, name=name, duty="D037 isolated check",
                      model=model, channel_id="channel-codex")
                 for level, name in [("coordinator", "Coordinator"), ("executor", "Worker A"), ("executor", "Worker B")]]
        result = json.dumps(dict(message="D037 team ready", work_mode="D037", roles=roles))
    dest.write_text(result)
    audit(dict(action="output", role=role, run=run))
    emit({"type": "turn.completed"})


if args == ["--version"]:
    print("codex offline-d037")
elif args == ["app-server", "--listen", "stdio://"]:
    probe()
elif len(args) == 2 and args[0] == "child" and args[1] in ("A", "B"):
    for _ in range(2400):
        if (evidence / ("release-" + args[1])).exists():
            break
        time.sleep(.1)
    else:
        sys.exit(1)
elif args[:1] == ["exec"] and args[-1:] == ["-"] and "-o" in args and model in args:
    task()
else:
    sys.exit("Unsupported offline command: " + repr(args))
