"""Run from runtime/ after building .local/crew-runtime. Uses one fresh Codex turn."""
import collections
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import tempfile
import time

def now():
    return datetime.now(timezone.utc).isoformat()

binary = Path(".local/crew-runtime").resolve()
trial = Path(tempfile.mkdtemp(prefix="live-", dir=binary.parent))
workspace = trial / "workspace"
workspace.mkdir()
observer = trial / "local-observer"
root = trial / ".crew"
req = dict(task="smoke", run="one", workspace=str(workspace), model="gpt-6.2-sol",
           prompt="Reply with exactly CREW_LIVE_OK and do not use tools.")
def start():
    subprocess.run([binary, "start", root], input=json.dumps(req), text=True, check=True, timeout=5)
def observe(*since):
    return json.loads(subprocess.check_output([binary, "observe", root, "one", *since],timeout=5))

started = now()
start()
dispatch_exit = now()
with subprocess.Popen([binary,"watch",root,"one",observer],stdout=subprocess.PIPE,text=True) as watch:
    for line in watch.stdout:
        last = json.loads(line)
        if last.get("session"):
            break
        if last["last_confirmed_state"]=="failed":
            raise RuntimeError("upstream failed before session binding")
        if (datetime.now(timezone.utc)-datetime.fromisoformat(started)).total_seconds()>90:
            raise TimeoutError("session binding")
    assert last["last_confirmed_state"] not in ("delivered","failed")
    watch.kill()
    watch.wait()
    exited = now()
    assert watch.returncode < 0
# Observe filesystem only while all aggregators are gone.
artifact = root/"one"/"delivery.txt"
deadline = time.monotonic()+100
while not artifact.exists() and time.monotonic()<deadline:
    time.sleep(.1)
assert artifact.read_text().strip()=="CREW_LIVE_OK"
time.sleep(.2)
reopened = now()
first, = json.loads(subprocess.check_output([binary,"reconnect",root,observer],timeout=5))
start()
second = observe(last["observed_at"])
counts = collections.Counter(e["type"] for e in second["events"])
assert counts["started"]==counts["upstream_started"]==counts["delivered"]==1
assert first["request"]==second["request"]==req and first["session"]==second["session"]==last["session"]
assert first["events"]==second["events"] and first["gap_from"]==last["observed_at"]
delivery = next(e for e in first["events"] if e["type"]=="delivered")
assert datetime.fromisoformat(exited)<datetime.fromisoformat(delivery["time"])<datetime.fromisoformat(reopened)
print(json.dumps(dict(started=started,dispatch_exit=dispatch_exit,observer_pid=watch.pid,
    observer_exit=exited,observer_returncode=watch.returncode,reopen=reopened,receipt=first),indent=2))
