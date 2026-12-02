"""Real Git and detached-worker test using only a new local fixture repository."""
from datetime import datetime, timezone
from pathlib import Path
import hashlib
import json
import os
import signal
import subprocess
import tempfile
import time

binary = Path(".local/crew-runtime").resolve()
trial = Path(tempfile.mkdtemp(dir=binary.parent, prefix="delivery-"))
repo, work, store = trial/"repo", trial/"交付 worktree", trial/"private"
repo.mkdir()
def git(cwd, *args):
    return subprocess.check_output(["git","-C",cwd,*args], text=True).strip()
def cli(*args, body=None):
    return subprocess.check_output([binary,*args], text=True, input=json.dumps(body) if body else None)
def state():
    return json.loads(cli("delivery-status",store,"plan"))
def wait(phase):
    deadline=time.monotonic()+15
    while time.monotonic()<deadline:
        s=state()
        if s["phase"]==phase:return s
        time.sleep(.1)
    raise RuntimeError(s)
def now():return datetime.now(timezone.utc).isoformat()
git(repo,"init","-q","-b","main")
git(repo,"config","user.email","fixture@invalid.example")
git(repo,"config","user.name","Delivery fixture")
(repo/"answer.txt").write_text("old\n")
git(repo,"add","answer.txt")
git(repo,"commit","-qm","base")
base=git(repo,"rev-parse","HEAD")
git(repo,"worktree","add","-qb","feature",str(work),base)
git(repo,"switch","--detach","-q")
plan=dict(id="plan", project_id="fixture",task_id="task",execution_id="run",revision=1,
          objective_version="goal.1",acceptance_criteria="answer.txt contains 42",developer_id="developer",
          reviewer_id="reviewer",acceptor_id="project-check",workspace=str(work),work_branch="feature",
          target_branch="main",target_before=base,artifact="answer.txt")
began=now()
cli("delivery-schedule",store,body=plan)
dispatch_exit=now()
(work/"answer.txt").write_text("42\n")
git(work,"add","answer.txt")
git(work,"commit","-qm","candidate")
candidate=git(work,"rev-parse","HEAD")
def receipt(gate,actor,seq,evidence):
    source=trial/(gate+".txt")
    source.write_text(evidence)
    return dict(request_id="r-"+gate,seq=seq,plan_id="plan",revision=1,candidate=candidate,
                step=gate,actor_id=actor,passed=True,evidence_file=str(source),
                evidence_sha256=hashlib.sha256(source.read_bytes()).hexdigest())
def send(r):
    cli("delivery-receive",store,body=r)
    cli("delivery-receive",store,body=r)
send(receipt("work","developer",3,git(work,"show","--stat","--oneline","HEAD")))
observed=wait("waiting_signoffs")
review=git(work,"diff","--check",base,candidate)
send(receipt("review","reviewer",9,f"fixture configured diff --check {base} {candidate}: success\n{review}"))
assert git(repo,"rev-parse","main")==base
pidfile=store/"plan"/"host"/"pid.json"
oldpid=json.loads(pidfile.read_text())
os.kill(oldpid,signal.SIGKILL)
time.sleep(.25)
# The test oracle supplies explicit fixture-only project evidence.
actual=git(work,"show",candidate+":answer.txt")
assert actual=="42"
send(receipt("acceptance","project-check",12,f"fixture check at {candidate}: actual={actual}"))
assert git(repo,"rev-parse","main")==base
cli("delivery-resume",store,"plan")
resumed_exit=now()
# No CLI observer or aggregate is running until the git target has moved.
deadline=time.monotonic()+15
while git(repo,"rev-parse","main")!=candidate and time.monotonic()<deadline:time.sleep(.1)
merged=now()
assert git(repo,"rev-parse","main")==candidate
wait("waiting_verify_target")
newpid=json.loads(pidfile.read_text())
assert oldpid!=newpid
actual=git(repo,"show","main:answer.txt")
assert actual=="42"
send(receipt("verify_target","project-check",15,f"fixture post-merge check main {candidate}: actual={actual}"))
completed=wait("completed")
cli("delivery-schedule",store,body=plan)
cli("delivery-resume",store,"plan")
time.sleep(.4)
target_log=git(repo,"reflog","show","--format=%gs","refs/heads/main").splitlines()
assert target_log.count("crew delivery plan")==1 and len(completed["receipts"])==4
print(json.dumps(dict(started=began,dispatcher_exit=dispatch_exit,resume_exit=resumed_exit,
                      merged_by=merged,first_pid=oldpid,recovered_pid=newpid,
                      merge_count=1,review_signoffs=1,fixture=str(trial),state=completed),indent=2))
