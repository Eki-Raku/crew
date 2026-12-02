"""Disable channel A while two named providers have ordinary tasks in flight."""
import hashlib
import importlib
import json
import shutil

import channel_providers as hosts
from processes import alive, require, wait_for, write_json
from window import data, evidence, launch, node_text, out, program, quit_window, read_events

ui = importlib.import_module("project-stop-window")
ui.project = "渠道停用 Debian"
ui.labels = {role: "Channel-task-" + role for role in "AB"}
report = ui.report


def options(label):
    combo = ui.lookup(label, ("combo box",))
    return [opt.name for menu in combo if menu and menu.getRoleName() == "menu" for opt in menu if opt]


def select_name(label, name):
    def populated():
        names = options(label)
        return names if name in names else None

    names = wait_for(populated, name)
    ui.choose(label, names.index(name))


def channel_id(provider):
    return "qa-" + provider


def channel_state():
    return {r[0]: dict(kind=r[1], enabled=bool(r[2]), models=json.loads(r[3]), provider_ref=r[4])
            for r in ui.db_read("SELECT id,kind,enabled,models,credential_ref FROM channels ORDER BY id")}


def register(role, provider, kind):
    name = channel_id(provider)
    ui.click("添加渠道")
    ui.field("渠道名称", name)
    ui.choose("本机配置", 1)  # Only the isolated Codex CLI is installed.
    select_name("渠道类型", {"api": "API", "relay": "中转"}[kind])
    ui.field("已有 Codex 提供方 ID", provider)
    ui.click("验证并添加")
    wait_for(lambda: name in channel_state(), name)
    config = channel_state()[name]
    require(config == dict(kind=kind, enabled=True, models=["fixture-" + provider],
                           provider_ref="codex-provider:" + provider), config)
    ui.click("修改Worker " + role + "的配置")
    select_name("执行渠道", "codex · " + name)
    select_name("执行模型", "fixture-" + provider)
    ui.click("保存员工配置")
    wait_for(lambda: ui.db_read("SELECT channel_id FROM employees WHERE name=?", ("Worker " + role,)) == [(name,)], name)


def disable_a():
    target = channel_id(hosts.providers["A"][0])
    def find_button():
        in_row = False
        for n in ui.tree():
            role = n.getRoleName()
            if role in ("section", "paragraph", "text", "static") and node_text(n).splitlines()[:1] == [target]:
                in_row = True
            if in_row and role in ("button", "push button") and n.name == "停用渠道":
                return n
    node = wait_for(find_button, "disable button in the " + target + " row")
    ui.scroll(node)
    require(node.queryAction().doAction(0), target)
    ui.record("click", label="停用渠道", channel=target)
    wait_for(lambda: not channel_state()[target]["enabled"], target + " disabled")
    require(channel_state()["qa-gateway"]["enabled"], "B also disabled")


def plan_task(role, label):
    ui.click("规划任务")
    select_name("执行员工", "Worker " + role)
    ui.field("本次工作说明", label)
    ui.click("确认保存")
    ui.lookup(label, ("heading",))


def endpoint_events():
    path = out / "providers.jsonl"
    return read_events(path) if path.exists() else []


def http_tasks(status):
    return [e for e in endpoint_events() if e["path"] == "/v1/responses" and e["status"] == status]


def result_for(run):
    rows = ui.db_read("SELECT artifact_id,locator,version FROM artifacts WHERE execution_id=?", (run,))
    require(len(rows) == 1, rows)
    journal = ui.journal(run)
    require(sum(e["type"] == "delivered" for e in journal) == sum(e["type"] == "upstream_started" for e in journal) == 1, run)
    return dict(artifact=rows[0], runtime=journal)


def snapshot():
    return dict(channels=channel_state(), executions=ui.states(),
                event_cursor=ui.db_read("SELECT max(seq) FROM events")[0][0],
                inputs=ui.db_read("SELECT count(*) FROM receipts WHERE json_extract(response,'$.op')='session.input'")[0][0],
                http_runs=[(e["provider"], e["run"]) for e in http_tasks("started")])


def verify():
    require(not data.exists(), "expected fresh data")
    shutil.copyfile("/checks/project-stop-codex.py", program)
    program.chmod(0o755)
    win, pid = launch()
    ui.setup()
    ui.click("应用设置")
    for role, (provider, kind) in hosts.providers.items():
        register(role, provider, kind)
    evidence("01-channels-enabled")
    ui.open_project()
    ui.plan("渠道停用只约束后续派发", "Both in-flight tasks finish. Only B accepts new work.")
    a, b = ui.start("A"), ui.start("B")
    wait_for(lambda: len(http_tasks("started")) == 2, "both upstream requests in flight")
    require({(e["provider"], e["run"]) for e in http_tasks("started")} == {("direct", a["run"]), ("gateway", b["run"])}, http_tasks("started"))
    report["before_disable"] = snapshot()
    ui.click("应用设置")
    disable_a()
    states = ui.states()
    require(all(states[e["run"]] == "running" and alive(e["upstream"]) for e in (a, b)), states)
    report["at_disable"] = snapshot()
    evidence("02-channel-a-disabled")
    ui.click("修改Worker B的配置")
    choices = options("执行渠道")
    require("codex · qa-direct" not in choices and "codex · qa-gateway" in choices, choices)
    report["channel_choices_for_B"] = choices
    select_name("执行渠道", "codex · qa-gateway")
    evidence("03-channel-options")
    ui.click("取消")
    ui.open_project()
    (out / "release-A").touch()
    wait_for(lambda: ui.states()[a["run"]] == "exited", "in-flight A delivered")
    require(ui.states()[b["run"]] == "running" and alive(b["upstream"]), "B did not survive A")
    (out / "release-B").touch()
    wait_for(lambda: ui.states()[b["run"]] == "exited", "in-flight B delivered")
    ui.contains(a["run"] + " · 已退出")
    ui.contains(b["run"] + " · 已退出")
    evidence("04-inflight-completed")
    for role in "AB":
        plan_task(role, ui.labels[role] + "-new")
    ui.click("派发", ui.labels["A"] + "-new")
    refusal = "Employee or channel is not eligible in this project."
    ui.contains(refusal)
    report["blocked_A_message"] = refusal
    require(len(ui.states()) == len(http_tasks("started")) == 2, "disabled A started new work")
    evidence("05-new-a-blocked")
    ui.click("派发", ui.labels["B"] + "-new")
    new = wait_for(lambda: next((e for e in ui.fixture_events() if e["action"] == "start" and e.get("role") == "B"
                                and e["run"] != b["run"]), None), "new B run")
    wait_for(lambda: ui.states().get(new["run"]) == "exited", "new B delivered")
    outputs = {}
    for label, entry in (("A", a), ("B", b), ("B-new", new)):
        outputs[label] = result_for(entry["run"])
        expected = ("Channel-delivery-" + label).encode()
        require(outputs[label]["artifact"][2] == hashlib.sha256(expected).hexdigest(), outputs[label])
    require([(e["provider"], e["run"]) for e in http_tasks("started")] ==
            [("direct", a["run"]), ("gateway", b["run"]), ("gateway", new["run"])], http_tasks("started"))
    require(len(http_tasks("delivered")) == 3 and not http_tasks("rejected"), endpoint_events())
    for provider in ("direct", "gateway"):
        statuses = {e["status"] for e in endpoint_events() if e["path"] == "/v1/models" and e["provider"] == provider}
        require(statuses == {401, 200}, statuses)
    before = snapshot()
    quit_window(win, pid, False)
    win, new_pid = launch()
    require(new_pid != pid, "desktop did not restart")
    ui.open_project()
    ui.contains(new["run"] + " · 已退出")
    evidence("06-reopened-tasks")
    ui.click("应用设置")
    ui.contains("已停用")
    evidence("07-reopened-channels")
    after = snapshot()
    require(before == after and after["inputs"] == 0, [before, after])
    report.update(result="passed", desktop_pids=[pid, new_pid], fixture_runs=dict(A=a, B=b, B_new=new),
                  outputs=outputs, before_reopen=before, after_reopen=after, provider_events=endpoint_events(),
                  upstream_invocations=[e for e in ui.fixture_events() if e["action"] == "invoke"])
    quit_window(win, new_pid, False)


if __name__ == "__main__":
    try:
        with hosts.serve():
            verify()
    except Exception as err:
        report["error"] = str(err)
        evidence("last-window")
        raise
    finally:
        write_json(out / "channel-disable-window.json", report)
