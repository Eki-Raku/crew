"""Verify two native turns. Each provider check uses a new chat in a new workspace."""
import argparse
import json
from pathlib import Path
import secrets
import subprocess
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument("harness", choices=["codex", "antigravity"])
args = parser.parse_args()
binary = Path(".local/crew-runtime").resolve()
trial = Path(tempfile.mkdtemp(dir=binary.parent, prefix="chat-"))
workspace = trial / "对话 工作区"
workspace.mkdir()
root, observer = trial / "runs", trial / "observer"
marker = "CREW_" + secrets.token_hex(5)
base = dict(chat_id="daily-chat", harness=args.harness, channel_id="native",
            provider_scope="native-default", runner_id="reference",
            duty_prompt="Follow the task. Use no tools.", workspace=str(workspace))
if args.harness == "codex":
    base["model"] = "gpt-6.2-sol"

def turn(run_id, prompt, previous=""):
    request = dict(base, run=run_id, prompt=prompt, resume_session=previous)
    for _ in range(2):
        subprocess.run([binary, "start", root], input=json.dumps(request), text=True, check=True)
    p = subprocess.run([binary, "watch", root, run_id, observer], text=True,
                       capture_output=True, check=True, timeout=180)
    snap = json.loads(p.stdout.splitlines()[-1])
    assert snap["last_confirmed_state"]=="delivered", snap
    assert Path(snap["artifact"]).read_text().strip()==marker, snap
    assert sum(e["type"]=="upstream_started" for e in snap["events"])==1
    return snap
first = turn("turn-1", f"Remember this marker and reply exactly {marker}")
second = turn("turn-2", "Reply exactly with the marker from my previous message.", first["session"])
assert first["session"] == second["session"]
assert all("task" not in s["request"] for s in (first,second))
receipt = trial / "receipt.json"
receipt.write_text(json.dumps([first,second], ensure_ascii=False, indent=2))
print(args.harness, first["session"], first["request"]["run"], second["request"]["run"], receipt)
