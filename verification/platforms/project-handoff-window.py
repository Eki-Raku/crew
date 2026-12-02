"""Follow two ordinary employee sessions using only the installed workbench for writes."""
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import time

from processes import alive, require, wait_for, write_json
from window import data, evidence, launch, out, program, quit_window

ui = importlib.import_module("project-stop-window")
ui.project = "D036 Debian"
ui.labels = {role: "D036-task-" + role for role in "AB"}
report = ui.report
at_submit = os.environ.get("HANDOFF_AT", "running")
buttons = ("button", "push button", "toggle button")


def worker(role):
    for name in ("Coordinator", "Worker " + role):
        if ui.item(name + " ▸", buttons):
            ui.click(name + " ▸")
    prefix = "Worker " + role + " · "
    label = wait_for(lambda: next((n.name for n in ui.tree() if n.getRoleName() in buttons
                                   and (n.name or "").startswith(prefix)), None), prefix)
    ui.click(label)
    ui.lookup("Worker " + role, ("heading",))


def owner(entry):
    rows = ui.db_read("""SELECT session_id,employee_id,native_id,owner,epoch,pending_command
                         FROM session_owners WHERE execution_id=?""", (entry["run"],))
    if rows:
        return dict(zip(("session", "employee", "native", "owner", "epoch", "pending"), rows[0]))


def state(entry):
    return ui.states().get(entry["run"])


def project_events():
    return [json.loads(row[0]) for row in ui.db_read("SELECT body FROM events ORDER BY seq")]


def owner_ui(entry):
    ui.contains(entry["session"])
    labels = {"automation": "自动", "human": "人工", "reconciling": "正在对账"}

    def matched():
        current = owner(entry)
        text = f"{labels[current['owner']]} · 属主代数 {current['epoch']}"
        if any(text in ui.node_text(n) for n in ui.tree()):
            return current

    return wait_for(matched, "current owner and epoch in the employee window")


def capture(name, a, b):
    evidence(name)
    report.setdefault("snapshots", []).append(dict(
        phase=name, time_ns=time.time_ns(), A=owner(a), B=owner(b), states=ui.states(),
        seq=project_events()[-1]["seq"], journals={k: [e["type"] for e in ui.journal(r["run"])]
                                                 for k, r in (("A", a), ("B", b))},
        upstream_calls=sum(e["action"] == "invoke" for e in ui.fixture_events())))


def deliver(role, entry):
    (out / ("release-" + role)).touch()
    wait_for(lambda: state(entry) == "exited", role + " delivery")
    rows = ui.db_read("SELECT artifact_id,locator,version FROM artifacts WHERE execution_id=?", (entry["run"],))
    require(len(rows) == 1, rows)
    require(sum(e["type"] == "delivered" for e in ui.journal(entry["run"])) == 1, role)
    return rows[0]


def reopen(win, pid):
    quit_window(win, pid, False)
    new_win, new_pid = launch()
    require(new_pid != pid, "desktop process was reused")
    ui.open_project()
    worker("A")
    return new_win, new_pid


def prepare_git_workspace():
    rows = ui.db_read("SELECT roots FROM projects WHERE name=?", (ui.project,))
    require(len(rows) == 1, rows)
    [root] = json.loads(rows[0][0])
    folder = Path(root).resolve()
    require(folder.is_relative_to(data.resolve()) and not (folder / ".git").exists(), folder)
    subprocess.run(["git", "init", "--quiet", folder], check=True)
    with (folder / ".git/info/exclude").open("a") as exclusions:
        exclusions.write("\n/.crew/\n")
    subprocess.run(["git", "-C", folder, "-c", "user.name=Fixture", "-c", "user.email=test@invalid",
                    "commit", "--quiet", "--allow-empty", "-m", "Start isolated D036 project"], check=True)
    require(not subprocess.check_output(["git", "-C", folder, "status", "--porcelain", "--untracked-files=all"]),
            "expected clean fixture project")
    return dict(root=str(folder), head=subprocess.check_output(["git", "-C", folder, "rev-parse", "HEAD"],
                                                               text=True).strip())


def check():
    require(at_submit in ("running", "delivered"), at_submit)
    history_mode = os.environ.get("HANDOFF_HISTORY", "absent")
    require(history_mode in ("absent", "present"), history_mode)
    workspace_mode = os.environ.get("HANDOFF_WORKSPACE", "daily")
    require(workspace_mode in ("daily", "git"), workspace_mode)
    require(not data.exists(), "expected fresh workbench data")
    report.update(at_submit=at_submit, upstream_history=history_mode, workspace_mode=workspace_mode,
                  empty_home_data=True, observation_seconds=15)
    shutil.copyfile("/checks/project-stop-codex.py", program)
    program.chmod(0o755)
    win, pid = launch()
    ui.setup()
    ui.open_project()
    if workspace_mode == "git":
        report["git_workspace"] = prepare_git_workspace()
    ui.plan("D036 单项接管与交回", "Only the selected employee changes owner. Both runs remain observable.")
    a, b = ui.start("A"), ui.start("B")
    for entry in (a, b):
        wait_for(lambda: owner(entry) and state(entry) == "running", entry["run"])
        require(owner(entry)["native"] == entry["session"], entry)
    initial_a, initial_b = owner(a), owner(b)
    require(a["session"] != b["session"] and initial_a["employee"] != initial_b["employee"], [a, b])
    require(all(o["owner"] == "automation" and o["epoch"] == 1 for o in (initial_a, initial_b)), "initial owners")
    worker("A")
    owner_ui(a)
    capture("01-two-running", a, b)
    ui.click("接管")
    wait_for(lambda: owner(a)["owner"] == "human", "A taken")
    taken = owner_ui(a)
    require(taken["epoch"] == 2 and owner(b) == initial_b, taken)
    require(all(alive(e[k]) for e in (a, b) for k in ("host", "upstream", "child")), "running trees")
    (out / "progress-A").touch()
    wait_for(lambda: any(e["type"] == "item.completed" for e in ui.journal(a["run"])), "A runtime progress")
    capture("02-a-human", a, b)
    worker("B")
    owner_ui(b)
    report["artifact_B"] = deliver("B", b)
    ui.contains(b["run"] + " · 已退出")
    ui.click("产物")
    ui.click("查看产物")
    ui.contains("D036-delivery-B")
    capture("03-b-delivered", a, b)

    win, reopened = reopen(win, pid)
    require(owner_ui(a) == taken and owner(b) == initial_b and state(a) == "running", "owner after reopening")
    capture("04-reopened-human", a, b)
    if at_submit == "delivered":
        report["artifact_A"] = deliver("A", a)
        ui.contains(a["run"] + " · 已退出")
        ui.click("产物")
        ui.click("查看产物")
        ui.contains("D036-delivery-A")
        require(owner_ui(a) == taken, "delivery changed owner")
        capture("05-a-artifact-while-human", a, b)

    ui.click("提交交回")
    wait_for(lambda: owner(a)["epoch"] > 2, "A handback recorded")
    owner_ui(a)
    capture("06-handback", a, b)
    if at_submit == "running":
        # The original input was already at EOF. Release only the existing process's output.
        report["artifact_A"] = deliver("A", a)
        ui.contains(a["run"] + " · 已退出")
    began = time.monotonic()
    time.sleep(report["observation_seconds"])
    report["elapsed_seconds"] = round(time.monotonic() - began, 3)
    owner_ui(a)
    capture("07-after-wait", a, b)
    win, final_pid = reopen(win, reopened)
    final_owner = owner_ui(a)
    if history_mode == "present" and final_owner["owner"] == "automation":
        ui.contains("已交回自动执行")
    capture("08-reopened-after-handback", a, b)
    ui.click("进度")
    owner_ui(a)
    capture("09-employee-progress", a, b)
    ui.click(ui.project)
    ui.click("时间线")
    ui.contains("会话属主变更")
    capture("10-project-timeline", a, b)
    events = project_events()
    commands = ui.db_read("""SELECT c.execution_id,c.session_id,c.received_epoch,c.operation,c.request_id,r.response
                             FROM owner_commands c JOIN receipts r USING (request_id) ORDER BY c.received_epoch""")
    commands = [dict(run=r, session=s, epoch=n, op=op, request=rid, response=json.loads(raw))
                for r, s, n, op, rid, raw in commands]
    require([(c["run"], c["epoch"], c["op"]) for c in commands] ==
            [(a["run"], 1, "session.takeover"), (a["run"], 2, "session.handback")], commands)
    require(all(c["response"]["ok"] for c in commands), commands)
    require(owner(b) == initial_b, "B ownership changed")
    receipts = [e for e in events if e["event"] == "execution.reconciled"
                and e["data"].get("execution_id") == a["run"]]
    require(all(e["source"]["kind"] in ("runner", "native") and
                e["data"].get("session_id") == taken["session"] and
                e["data"].get("owner_epoch") == 3 and
                e["data"].get("request_id") == commands[-1]["request"] for e in receipts), receipts)
    pending = final_owner["owner"] == "reconciling"
    if pending:
        require(final_owner["pending"] == commands[-1]["request"], final_owner)
    else:
        resolved = any(e["data"].get("decision") in ("continue_original", "already_done") for e in receipts)
        require(final_owner["owner"] == "automation" and resolved, "automated owner without confirmed handback")
    inputs = [json.loads(row[0]) for row in ui.db_read("""SELECT response FROM receipts
                WHERE json_extract(response,'$.op')='session.input'""")]
    invocations = [e for e in ui.fixture_events() if e["action"] == "invoke"]
    initial_time = report["snapshots"][0]["time_ns"]
    calls_after = [e for e in invocations if e["time_ns"] > initial_time]
    task_calls_after = [e for e in calls_after if e["args"][:1] not in (["--version"], ["app-server"])]
    require(not task_calls_after and not inputs, [task_calls_after, inputs])
    require(all(sum(e["type"] == "upstream_started" for e in ui.journal(entry["run"])) == 1
                for entry in (a, b)), "unexpected upstream restart")
    report.update(desktop_pids=[pid, reopened, final_pid], fixture_runs={"A": a, "B": b},
                  upstream_invocations=invocations, task_calls_after_takeover=task_calls_after,
                  input_receipts=inputs, owner_commands=commands, project_events=events,
                  independent_receipts=receipts, runtime_journals={k: ui.journal(e["run"]) for k, e in (("A", a), ("B", b))},
                  final_owner=final_owner, result="pending" if pending else "automated")
    if history_mode == "present":
        history = [e for e in ui.fixture_events() if e["action"] == "native_history"]
        report["native_history"] = history
        require(len(history) == 1 and history[0]["session"] == a["session"], history)
        receipt = receipts[-1]["data"]
        require(receipt["messages"] == "verified" and receipt["artifacts"] == "verified", receipt)
        require(any(e["source"] == {"kind": "native", "ref": a["session"]}
                    and e["artifact"]["version"] == history[0]["sha256"] for e in receipt["evidence"]), receipt)
        if workspace_mode == "git":
            require(not pending and final_owner["epoch"] == 4 and final_owner["pending"] is None, final_owner)
            require(receipt["decision"] == "already_done" and receipt["workspace"] == receipt["task"] == "verified", receipt)
            require(any(e["source"] == {"kind": "runner", "ref": report["git_workspace"]["root"]} and
                        e["artifact"]["version"] == report["git_workspace"]["head"] for e in receipt["evidence"]), receipt)
    quit_window(win, final_pid, False)


if __name__ == "__main__":
    try:
        check()
    except Exception as err:
        report["error"] = str(err)
        evidence("last-window")
        raise
    finally:
        write_json(out / "project-handoff-window.json", report)
