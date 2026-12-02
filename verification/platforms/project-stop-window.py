"""Exercise D-037 through the installed GTK/WebKit desktop and audit its persisted receipts."""
from collections import Counter
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import time

import pyatspi as at
from gi.repository import GLib
from window import data, evidence, launch, node_text, out, paste, program, quit_window, read_events, tree
from processes import alive, linux_process, require, wait_for, write_json

project = "D037 Debian"
labels = {k: "D037-task-" + k for k in "AB"}
report = {"candidate": os.environ["CREW_VERIFIED_REV"], "upstream": "offline Codex protocol fixture", "model_execution": False, "actions": []}


def record(action, **detail):
    report["actions"].append(dict(action=action, time_ns=time.time_ns(), **detail))
    print(action, detail, flush=True)


def item(label, roles, after=None):
    inside = after is None
    for node in tree():
        try:
            role = node.getRoleName()
            name = node.name
        except GLib.Error as err:
            if err.domain == "atspi_error" and ("No such interface" in err.message or "no longer exists" in err.message):
                continue
            raise
        if after and role == "heading":
            inside = name == after
        if inside and role in roles and name == label:
            return node


def lookup(label, roles, after=None):
    return wait_for(lambda: item(label, roles, after), label + " " + str(after or ""))


def scroll(node):
    try:
        node.queryComponent().scrollTo(at.SCROLL_ANYWHERE)
    except (AttributeError, NotImplementedError):
        pass


def click(label, after=None):
    roles = ("push button", "button", "toggle button")
    def ready():
        n = item(label, roles, after)
        return n if n and n.getState().contains(at.STATE_SENSITIVE) else None
    node = wait_for(ready, "enabled " + label + " " + str(after or ""))
    scroll(node)
    require(node.queryAction().doAction(0), label)
    record("click", label=label, task=after)


def field(label, value):
    n = lookup(label, ("entry", "text"))
    scroll(n)
    n.queryComponent().grabFocus()
    subprocess.run(["xdotool", "key", "ctrl+a"], check=True)
    paste(value)
    wait_for(lambda: value in node_text(n), label)
    record("input", label=label, value=value)


def choose(label, index):
    def populated():
        combo = item(label, ("combo box",))
        if combo and any(menu.getRoleName() == "menu" and menu.childCount > index for menu in combo if menu):
            return combo
    n = wait_for(populated, f"{label} with option {index}")
    scroll(n)
    n.queryComponent().grabFocus()
    subprocess.run(["xdotool", "key", "space", "Home", *(["Down"] * index), "Return"], check=True)
    record("select", label=label, option=index)


def contains(label):
    return wait_for(lambda: next((n for n in tree() if label in node_text(n)), None), label)


def setup():
    click("扫描本机应用")
    click("验证并接入")
    choose("已验证渠道", 1)
    choose("总控模型", 1)
    click("确认模型并创建总控")
    click("开始配置对话")
    click("确认配置并选择场景")
    choose("场景", 1)
    field("名称", project)
    click("创建项目和员工")
    contains("项目与团队")


def open_project():
    click("工作台")
    click(project)
    lookup("新建固定目标", ("button", "push button"))


def plan(goal="D037 concurrent tasks", acceptance="Only A stops and only B delivers."):
    click("新建固定目标")
    field("目标原文", goal)
    field("验收条件（每行一项）", acceptance)
    click("确认保存")
    for i, key in enumerate("AB", start=2):
        click("规划任务")
        choose("执行员工", i)
        field("本次工作说明", labels[key])
        click("确认保存")
        lookup(labels[key], ("heading",))


def fixture_events():
    path = out / "upstream.jsonl"
    return read_events(path) if path.exists() else []


def start(role):
    click("派发", labels[role])
    return wait_for(lambda: next((e for e in fixture_events() if e.get("role") == role and
                                 e["action"] == "start"), None), "native process " + role)


def journal(run):
    path = next(data.glob("organization/crew-v1/project-runs/*/" + run + "/events.jsonl"))
    return read_events(path)


def db_read(query, args=()):
    path = next(data.rglob("control.sqlite3"))
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
        return db.execute(query, args).fetchall()


def states():
    return dict(db_read("SELECT id,state FROM executions"))


def receipts(run):
    events = [json.loads(row[0]) for row in db_read("SELECT body FROM events ORDER BY seq")]
    return [e for e in events if e["data"].get("execution_id") == run]


def proc_tree(entry):
    return [linux_process(entry[k]) for k in ("host", "upstream", "child")]


def final_state(a, b):
    runs = (a["run"], b["run"])
    require(states() == {runs[0]: "stopped", runs[1]: "exited"}, states())
    result = {}
    for role, run in zip("AB", runs):
        events = receipts(run)
        journal_events = journal(run)
        project_states = [e["data"]["state"] for e in events if e["event"] == "execution.state"]
        native = Counter(e["type"] for e in journal_events)
        outputs = db_read("SELECT artifact_id,locator,version FROM artifacts WHERE execution_id=?", (run,))
        require(native["started"] == native["upstream_started"] == native["thread.started"] == 1, native)
        require(sum(e["action"] == "start" and e["role"] == role for e in fixture_events()) == 1, role)
        require(sum(e["action"] == "output" and e["role"] == role for e in fixture_events()) == (role == "B"), role)
        require(native["delivered"] == (role == "B") and native["stopped"] == (role == "A"), native)
        require(project_states.count("stop_requested") == project_states.count("stopped") == (role == "A"), project_states)
        require(len(outputs) == (role == "B"), outputs)
        requests = db_read("SELECT response FROM receipts WHERE request_id=?", ("stop-" + run,))
        require(len(requests) == (role == "A"), requests)
        response = json.loads(requests[0][0]) if requests else None
        require(sum(e["event"] == "artifact.registered" for e in events) == (role == "B"), events)
        if role == "A":
            require(response["ok"], response)
            sources = {e["data"]["state"]: e["source"] for e in events if e["event"] == "execution.state"}
            require(sources["stop_requested"] == {"kind": "user", "ref": "stop-" + run} and
                    sources["stopped"]["kind"] == "runner", sources)
            require(project_states.index("stop_requested") < project_states.index("stopped"), project_states)
        result[role] = dict(run=run, session=next(e["id"] for e in journal_events if e["type"] == "thread.started"),
                            stop_response=response, domain_events=events, runtime_events=journal_events, artifacts=outputs)
    return result


def verify():
    shutil.copyfile("/checks/project-stop-codex.py", program)
    program.chmod(0o755)
    win, pid = launch()
    setup()
    open_project()
    plan()
    a, b = start("A"), start("B")
    entries = {"A": a, "B": b}
    require(a["run"] != b["run"] and a["session"] != b["session"], entries)
    trees = {k: proc_tree(v) for k, v in entries.items()}
    for nodes in trees.values():
        require(all(n and alive(n["pid"]) for n in nodes), nodes)
        require(nodes[1]["parent"] == nodes[0]["pid"] and nodes[2]["parent"] == nodes[1]["pid"], nodes)
    report.update(fixture_runs=entries, trees_before=trees, desktop_pid=pid)
    lookup("停止执行", ("button",), labels["B"])
    evidence("both-running")
    click("停止执行", labels["A"])
    wait_for(lambda: states().get(a["run"]) == "stopped" and all(not alive(a[k]) for k in ("host", "upstream", "child")), "A stopped and all three processes ceased executing")
    surviving = proc_tree(b)
    require(all(n and alive(n["pid"]) for n in surviving) and states()[b["run"]] == "running", surviving)
    report.update(a_tree_after=proc_tree(a), b_tree_after=surviving)
    contains(a["run"] + " · 已停止")
    contains(b["run"] + " · 运行中")
    evidence("only-a-stopped")
    (out / "release-B").touch()
    wait_for(lambda: states().get(b["run"]) == "exited", "B delivery")
    wait_for(lambda: all(not alive(b[k]) for k in ("host", "upstream", "child")), "B tree naturally exited")
    started = time.monotonic()
    while any(node for v in entries.values() for node in proc_tree(v)) and time.monotonic() - started < 20:
        time.sleep(0.25)
    remaining = {k: proc_tree(v) for k, v in entries.items()}
    report.update(trees_before_close=remaining, reap_observation_seconds=round(time.monotonic() - started, 2))
    report["reaped_while_open"] = all(node is None for nodes in remaining.values() for node in nodes)
    before = final_state(a, b)
    report["before_reopen"] = before
    quit_window(win, pid, False)
    win, new_pid = launch()
    require(new_pid != pid, new_pid)
    open_project()
    report["trees_after_reopen"] = {k: proc_tree(v) for k, v in entries.items()}
    contains(a["run"] + " · 已停止")
    contains(b["run"] + " · 已退出")
    evidence("reopened-tasks")
    click("查看产物")
    contains("D037-delivery-B")
    evidence("reopened-artifact")
    click("时间线")
    contains("已请求停止，等待执行结束 · " + a["run"])
    contains("已停止 · " + a["run"])
    evidence("reopened-timeline")
    after = final_state(a, b)
    require(before == after, "receipts changed on desktop reopen")
    report.update(reopened_pid=new_pid, after_reopen=after, business_result="passed",
                  result="passed" if report["reaped_while_open"] else "process_reap_incomplete")
    print(report["result"], flush=True)
    quit_window(win, new_pid, False)


if __name__ == "__main__":
    try:
        verify()
    except Exception as err:
        report["error"] = str(err)
        evidence("last-window")
        raise
    finally:
        write_json(out / "project-stop-window.json", report)

    if not report["reaped_while_open"]:
        sys.exit(2)
