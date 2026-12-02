"""Open dispatches and delivery receipts from a two-employee managed project in GTK."""
import importlib
import json
import os
import shutil

from processes import require, wait_for, write_json
from window import evidence, launch, node_text, out, program, quit_window

ui = importlib.import_module("project-stop-window")
buttons = ("button", "push button", "toggle button")


def select_person(name):
    for position in dict.fromkeys(("Coordinator", name)):
        if ui.item(position + " ▸", buttons):
            ui.click(position + " ▸")
    prefix = name + " · "
    label = wait_for(lambda: next((n.name for n in ui.tree() if n.getRoleName() in buttons and
                                  (n.name or "").startswith(prefix)), None), prefix)
    ui.click(label)
    ui.lookup(name, ("heading",))


def below(node):
    yield node
    for child in node:
        if child:
            yield from below(child)


def rows():
    return [[n for n in below(row)] for row in ui.tree() if row.getRoleName() == "list item"]


def entry(kind, role, action):
    def find():
        for group in rows():
            words = [node_text(n) for n in group]
            if any(kind in word for word in words) and any(ui.labels[role] in word for word in words):
                return next((n for n in group if n.getRoleName() in buttons and n.name == action), None)
    return wait_for(find, kind + " / " + role + " / " + action)


def content_labels():
    return {k for k, label in ui.labels.items() if any(label in node_text(n) for group in rows() for n in group)}


def open_entry(kind, role, action):
    button = entry(kind, role, action)
    button.queryComponent().grabFocus()
    require(button.queryAction().doAction(0), kind)
    ui.lookup("返回时间线", buttons)


def verify(report):
    ui.project = "D030 project"
    ui.labels = {role: "D030-task-" + role for role in "AB"}
    shutil.copyfile("/checks/project-stop-codex.py", program)
    program.chmod(0o755)
    win, pid = launch()
    ui.setup()
    ui.open_project()
    ui.plan("D029 and D030 project timeline", "Open the right dispatch and delivery.")
    runs = {role: ui.start(role)["run"] for role in "AB"}
    for role in "AB":
        (out / ("release-" + role)).touch()
    wait_for(lambda: all(ui.states().get(run) == "exited" for run in runs.values()), "two independent deliveries")
    select_person("Coordinator")
    ui.click("时间线")
    ui.lookup("所管项目", buttons)
    wait_for(lambda: content_labels() == set("AB"), "manager sees both employees")
    entry("派发已记录", "A", "查看任务").queryComponent().grabFocus()
    evidence("managed-timeline")
    open_entry("派发已记录", "A", "查看任务")
    ui.lookup(ui.labels["A"], ("heading",))
    ui.contains(runs["A"])
    ui.lookup("任务步骤", ("heading",))
    evidence("dispatch-task")
    ui.click("返回时间线")
    require(entry("派发已记录", "A", "查看任务").getState().contains(ui.at.STATE_FOCUSED), "dispatch focus on return")
    open_entry("步骤回执", "B", "查看产物")
    ui.lookup(ui.labels["B"], ("heading",))
    ui.contains(runs["B"])
    ui.contains("D030-delivery-B")
    evidence("receipt-artifact")
    ui.click("返回时间线")
    require(entry("步骤回执", "B", "查看产物").getState().contains(ui.at.STATE_FOCUSED), "receipt focus on return")
    ui.click("只看本人")
    ui.contains("暂无已记录事件")
    require(not content_labels(), "self filter retained employee events")
    evidence("coordinator-self")
    ui.click("所管项目")
    wait_for(lambda: content_labels() == set("AB"), "restore both employees")
    for role in "AB":
        select_person("Worker " + role)
        ui.click("进度")
        entry("步骤回执", role, "查看产物")
        require(content_labels() == {role} and not ui.item("所管项目", buttons), "executor scope " + role)
    events = [json.loads(row[0]) for row in ui.db_read("SELECT body FROM events ORDER BY seq")]
    report.update(result="passed", runs=runs,
                  anchors=[e for e in events if e["event"] in ("execution.reserved", "step.recorded", "artifact.registered")],
                  manager_default=["A", "B"], self_only=[], restored=["A", "B"], executor_views={"A":["A"], "B":["B"]},
                  opened_task=ui.labels["A"], opened_product="D030-delivery-B", returned_focus_twice=True)
    quit_window(win, pid, False)


if __name__ == "__main__":
    report = {"candidate": os.environ["CREW_VERIFIED_REV"], "commercial_traffic": False}
    try:
        verify(report)
    except Exception as error:
        report["error"] = str(error)
        evidence("last-window")
        raise
    finally:
        write_json(out / "project-timeline-window.json", report)
