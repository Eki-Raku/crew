"""Reopen a regular project after a detached delivery, using the installed desktop."""
from collections import Counter
from datetime import datetime, timezone
import importlib
import json
import os
import shutil
import subprocess
import time
import uuid

ui = importlib.import_module("project-stop-window")
from window import data, evidence, launch, out, program, quit_window
from processes import alive, require, wait_for, write_json


def now():
    return datetime.now(timezone.utc).isoformat()


def instant(stamp):
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def cursor(run):
    for f in data.glob("organization/crew-v1/desktop-observer/*.json"):
        row = json.loads(f.read_text()).get(run)
        if row:
            return row


def observed(run):
    return [e for e in ui.receipts(run) if e["event"] == "observation.changed"]


def counts(run):
    return dict(executions=ui.db_read("SELECT count(*) FROM executions")[0][0],
                native_launches=sum(e["action"] == "start" and e["run"] == run for e in ui.fixture_events()),
                outputs=sum(e["action"] == "output" and e["run"] == run for e in ui.fixture_events()),
                artifacts=ui.db_read("SELECT count(*) FROM artifacts WHERE execution_id=?", (run,))[0][0],
                deliveries=Counter(e["type"] for e in ui.journal(run))["delivered"])


def dispatch_planned_step(task_id, kind):
    task = json.loads(ui.db_read("SELECT body FROM tasks WHERE id=?", (task_id,))[0][0])
    step = next(s for s in task["steps"] if s["kind"] == kind)
    employee = task["employee_id"]
    config = json.loads(ui.db_read("SELECT config FROM employees WHERE id=?", (employee,))[0][0])
    after = "run-" + str(uuid.uuid4())
    request = dict(version="crew.v1", kind="request", op="execution.dispatch", request_id="offline-" + after,
                   data=dict(project_id=task["project_id"], execution_id=after, task_id=task_id,
                             step=dict(id=step["id"], revision=step["revision"]), employee_id=employee,
                             config_revision=config["revision"], objective=task["objective"], previous_execution_id=None))
    proc = subprocess.run(["/checks/offline-project-step", str(data / "organization")],
                          input=json.dumps(request), capture_output=True, text=True, check=True)
    require(json.loads(proc.stdout)["ok"], proc.stdout)
    return after


def verify(report):
    ui.project = "D035 Debian"
    ui.labels = {k: "D035-task-" + k for k in "AB"}
    shutil.copyfile("/checks/project-stop-codex.py", program)
    program.chmod(0o755)
    win, pid = launch()
    ui.setup()
    ui.open_project()
    ui.plan("D035 project recovery", "Recover the same work and delivery once.")
    a = ui.start("A")
    run = a["run"]
    ui.contains(run + " · 运行中")
    wait_for(lambda: (cursor(run) or {}).get("events_read", 0) >= 3, "initial desktop read of existing execution")
    evidence("running")
    quit_window(win, pid, False)
    closed = now()
    old = cursor(run)
    require(old and not observed(run), old)
    require(all(alive(a[k]) for k in ("host", "upstream", "child")), a)
    (out / "progress-A").touch()
    wait_for(lambda: any(e["type"] == "item.completed" for e in ui.journal(run)), "offline progress")
    (out / "release-A").touch()
    wait_for(lambda: ui.states().get(run) == "exited", "offline project delivery")
    facts = ui.journal(run)
    require(not alive(pid), pid)
    expected = dict(executions=1, native_launches=1, outputs=1, artifacts=1, deliveries=1)
    require(counts(run) == expected, counts(run))
    task_id = ui.db_read("SELECT task_id FROM executions WHERE id=?", (run,))[0][0]
    after = dispatch_planned_step(task_id, "acceptance")
    wait_for(lambda: ui.states().get(after) == "exited", "independent follow-up step delivery")
    require(not cursor(after), "desktop confirmed an unseen execution")
    unseen_facts = ui.journal(after)
    require(all(instant(closed) <= instant(e["time"]) for e in unseen_facts), unseen_facts)
    expected["executions"] = 2
    start = now()
    win, new_pid = launch()
    require(new_pid != pid, new_pid)
    ui.open_project()
    ui.contains(run + " · 已退出")
    for label in ("桌面观测空窗", "上次确认", "重开读回", "补取来源", "codex.exec.json / item.completed", "host / delivered"):
        ui.contains(label)
    ui.contains("首次读回 · 此前无桌面确认记录")
    ui.contains("首条独立记录")
    first = observed(after)
    require(len(first) == 1 and first[0]["source"]["ref"] == "desktop-project-first-read", first)
    first_gap = first[0]["data"]["gaps"][0]
    require(first_gap["from"] == unseen_facts[0]["time"] and instant(unseen_facts[-1]["time"]) < instant(start), first_gap)
    require(counts(after) == expected, counts(after))
    result = observed(run)
    require(len(result) == 1 and len(result[0]["data"]["gaps"]) == 1, result)
    gap = result[0]["data"]["gaps"][0]
    require(gap["from"] == old["confirmed_at"] and gap["coverage"] == "partial", gap)
    require(instant(gap["from"]) <= instant(closed) <= instant(start) <= instant(gap["to"]) <= instant(now()), gap)
    suffix = facts[old["events_read"]:]
    require(suffix and all(e["source"] + " / " + e["type"] in gap["reason"] for e in suffix), suffix)
    require(all(instant(closed) <= instant(e["time"]) < instant(start) for e in suffix), suffix)
    subprocess.run(["xdotool", "mousemove", "800", "740", "click", "--repeat", "8", "5"], check=True)
    wait_for(lambda: 175 < ui.contains("补取来源").queryComponent().getExtents(ui.at.DESKTOP_COORDS).y < 825,
             "backfill text inside the actual workbench viewport")
    evidence("recovered")
    ui.click("查看产物")
    ui.contains("D035-delivery-A")
    evidence("delivery")
    ui.click("时间线")
    ui.contains("桌面观测已恢复")
    ui.click("目标")
    time.sleep(5.6)
    require(observed(run) == result and counts(run) == expected, "refresh changed recovery or output")
    quit_window(win, new_pid, False)
    win, last_pid = launch()
    ui.open_project()
    ui.contains("codex.exec.json / item.completed")
    require(observed(run) == result and counts(run) == expected, "another launch changed completed run")
    require(observed(after) == first and counts(after) == expected, "unseen step duplicated on another launch")
    report["previously_unobserved_step"] = dict(execution=after, journal=unseen_facts, observation=first[0], counts=counts(after))
    report.update(result="passed", task=ui.labels["A"], run=run, native_session=a["session"],
                  desktop_pids=[pid, new_pid, last_pid], workers={k: a[k] for k in ("host", "upstream", "child")},
                  old_cursor=old, confirmed_desktop_exit=closed, next_launch_requested=start,
                  prior_events=facts[:old["events_read"]], offline_events=suffix, observation=result[0],
                  after_second_reopen=counts(run), product="D035-delivery-A")
    # Keep the desktop alive on its setup page, then exit as soon as the independent
    # launch reaches the upstream, before anyone has opened the project to observe B.
    ui.click("首次使用")
    ui.contains("项目与团队")
    task_b = ui.db_read("SELECT id FROM tasks WHERE json_extract(body,'$.instructions')=?", (ui.labels["B"],))[0][0]
    unseen = dispatch_planned_step(task_b, "work")
    wait_for(lambda: any(e["action"] == "start" and e["run"] == unseen for e in ui.fixture_events()), "B upstream started")
    quit_window(win, last_pid, False)
    exit_b = now()
    require(not cursor(unseen), "B already had a desktop cursor at exit")
    (out / "release-B").touch()
    wait_for(lambda: ui.states().get(unseen) == "exited", "B delivered while desktop absent")
    b_events = ui.journal(unseen)
    require(instant(b_events[0]["time"]) < instant(exit_b) < instant(b_events[-1]["time"]), b_events)
    win, final_pid = launch()
    ui.open_project()
    ui.contains(unseen + " · 已退出")
    b_obs = observed(unseen)
    require(len(b_obs) == 1 and b_obs[0]["source"]["ref"] == "desktop-project-first-read" and
            b_obs[0]["data"]["gaps"][0]["from"] == b_events[0]["time"], b_obs)
    ui.click("刷新")
    expected["executions"] = 3
    require(observed(unseen) == b_obs and all(counts(r) == expected for r in (run, after, unseen)), "duplicate after B")
    evidence("first-read-after-exit")
    report["exited_before_first_read"] = dict(execution=unseen, desktop_exit=exit_b, journal=b_events,
                                              cursor_at_exit=None, observation=b_obs[0], counts=counts(unseen))
    report["desktop_pids"].append(final_pid)
    quit_window(win, final_pid, False)


if __name__ == "__main__":
    report = {"candidate": os.environ["CREW_VERIFIED_REV"], "commercial_traffic": False}
    try:
        verify(report)
    except Exception as error:
        report["error"] = str(error)
        evidence("last-window")
        raise
    finally:
        write_json(out / "project-recovery-window.json", report)
