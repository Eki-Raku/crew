"""Reopen a regular project after a detached delivery, using the installed desktop."""
from collections import Counter
from datetime import datetime, timezone
import importlib
import json
import os
import shutil
import time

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
        if row and row["events_read"] >= 3:
            return row


def observed(run):
    return [e for e in ui.receipts(run) if e["event"] == "observation.changed"]


def counts(run):
    return dict(executions=ui.db_read("SELECT count(*) FROM executions")[0][0],
                native_launches=sum(e["action"] == "start" and e["run"] == run for e in ui.fixture_events()),
                outputs=sum(e["action"] == "output" and e["run"] == run for e in ui.fixture_events()),
                artifacts=ui.db_read("SELECT count(*) FROM artifacts WHERE execution_id=?", (run,))[0][0],
                deliveries=Counter(e["type"] for e in ui.journal(run))["delivered"])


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
    wait_for(lambda: cursor(run), "initial desktop read of existing execution")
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
    start = now()
    win, new_pid = launch()
    require(new_pid != pid, new_pid)
    ui.open_project()
    ui.contains(run + " · 已退出")
    for label in ("桌面观测空窗", "上次确认", "重开读回", "补取来源", "codex.exec.json / item.completed", "host / delivered"):
        ui.contains(label)
    result = observed(run)
    require(len(result) == 1 and len(result[0]["data"]["gaps"]) == 1, result)
    gap = result[0]["data"]["gaps"][0]
    require(gap["from"] == old["confirmed_at"] and gap["coverage"] == "partial", gap)
    require(instant(gap["from"]) <= instant(closed) <= instant(start) <= instant(gap["to"]) <= instant(now()), gap)
    suffix = facts[old["events_read"]:]
    require(suffix and all(e["source"] + " / " + e["type"] in gap["reason"] for e in suffix), suffix)
    require(all(instant(closed) <= instant(e["time"]) < instant(start) for e in suffix), suffix)
    ui.scroll(ui.contains("桌面观测空窗"))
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
    report.update(result="passed", task=ui.labels["A"], run=run, native_session=a["session"],
                  desktop_pids=[pid, new_pid, last_pid], workers={k: a[k] for k in ("host", "upstream", "child")},
                  old_cursor=old, confirmed_desktop_exit=closed, next_launch_requested=start,
                  prior_events=facts[:old["events_read"]], offline_events=suffix, observation=result[0],
                  after_second_reopen=counts(run), product="D035-delivery-A")
    quit_window(win, last_pid, False)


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
