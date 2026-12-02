"""From runtime/, test one selected upstream in a NEW workspace; uses real provider quota."""
import argparse
import collections
import json
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument("upstream", choices=["antigravity", "claude", "codex"])
parser.add_argument("--model", default="")
parser.add_argument("--expected-error")
args = parser.parse_args()
model = args.model or ("gpt-6.2-sol" if args.upstream == "codex" else "")
binary = Path(".local/crew-runtime").resolve()
trial = Path(tempfile.mkdtemp(dir=binary.parent, prefix="adapter-"))
workspace = trial / "验证 工作区"
workspace.mkdir()
root, observer = trial / "runs", trial / "observer"
request = dict(task="smoke", run="one", workspace=str(workspace),
               harness=args.upstream, channel_id="native-"+args.upstream, runner_id="local-smoke", provider_scope="native-default", model=model,
               duty_prompt="For this diagnostic return only the requested marker.",
               prompt="Reply with exactly CREW_ADAPTER_OK. Do not use tools.")
def start():
    subprocess.run([binary, "start", root], input=json.dumps(request),
                   text=True, check=True, timeout=10)
start()
start()
p = subprocess.run([binary, "watch", root, "one", observer], text=True,
                   capture_output=True, check=True, timeout=180)
last = json.loads(p.stdout.splitlines()[-1])
start()
snap, = json.loads(subprocess.check_output([binary, "reconnect", root, observer]))
assert snap["session"] == last["session"] and snap["request"]["workspace"] == str(workspace)
counts = collections.Counter(e["type"] for e in snap["events"])
assert counts["upstream_started"] == counts["started"] == 1
if args.expected_error:
    assert snap["failure"]["code"] == args.expected_error and "artifact" not in snap, snap
else:
    assert snap["last_confirmed_state"] == "delivered" and counts["delivered"] == 1
    assert Path(snap["artifact"]).read_text().strip() == "CREW_ADAPTER_OK"
(trial / "receipt.json").write_text(json.dumps(snap, ensure_ascii=False, indent=2))
print(trial / "receipt.json", snap["last_confirmed_state"], snap["session"], dict(counts))
