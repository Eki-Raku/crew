#!/usr/bin/env python3
"""Run the fixed-goal signoff and cross-channel continuation with native CLIs."""
import argparse
import datetime
import json
from pathlib import Path
import subprocess
import time
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", required=True, type=Path)
    parser.add_argument("--root", required=True, type=Path, help="new isolated directory")
    parser.add_argument("--codex-model", default="gpt-6.2-sol")
    parser.add_argument("--antigravity-model", default="gemini-4-hydrogen-high")
    parser.add_argument("--timeout", type=int, default=150)
    args = parser.parse_args()

    worker = args.worker.resolve(strict=True)
    root = args.root.absolute()
    root.mkdir(mode=0o700)
    work = root / "中文 接续验收"
    work.mkdir(mode=0o700)
    machine = root / "machine"
    print(f"独立验收目录 {root}", flush=True)

    def call(op, data, request=None):
        req = {"op": op, "data": data, "request_id": request or str(uuid.uuid4())}
        proc = subprocess.run([str(worker), "mvp", str(machine)], input=json.dumps(req),
                              text=True, capture_output=True, check=True, timeout=20)
        reply = json.loads(proc.stdout)
        if not reply["ok"]:
            problem = reply["error"]
            raise RuntimeError(f'{op}: {problem["code"]} {problem["message"]}')
        return reply["data"]

    def poll(project, task, execution_id, employee, channel):
        deadline = time.monotonic() + args.timeout
        while time.monotonic() < deadline:
            current = next(t for t in call("project.read", {"project_id": project})["tasks"]
                           if t["id"] == task)
            run = next(e for e in current["executions"] if e["id"] == execution_id)
            if run["employee_id"] != employee or run["channel_id"] != channel:
                raise RuntimeError("identity on the execution differs from the selected employee")
            if current["state"] == "awaiting_review" and run.get("session_id") and run.get("artifact"):
                return run
            if run["state"] in {"failed", "unknown", "stopped"}:
                raise RuntimeError(f'{channel} execution {execution_id} {run["state"]}: {run.get("error")}')
            time.sleep(1)
        raise RuntimeError(f"{channel} execution {execution_id} did not settle in time")

    def artifact(project, task, run):
        return call("artifact.read", {"project_id": project, "task_id": task, "execution_id": run["id"],
                                      "artifact_id": run["artifact"]["id"]})

    if call("workspace.read", {})["projects"]:
        raise RuntimeError("acceptance requires an empty store")
    project = call("project.create", {"name": "Go 实物复验", "directory": str(work)})["project_id"]
    position = call("position.create", {"project_id": project, "name": "说明撰写"})["position_id"]
    employees = []
    for label, provider, model in [
        ("本机 Codex", "codex", args.codex_model),
        ("本机 Antigravity", "antigravity", args.antigravity_model),
    ]:
        employees.append(call("employee.save", {
            "project_id": project, "position_id": position, "name": label, "channel_id": provider,
            "model": model, "instructions": "只处理本次合成文本。无需运行命令或改变文件。"
        })["employee_id"])
    task = call("task.create", {"project_id": project, "title": "白鹭说明验收",
                               "objective": "这是一项无副作用的交付测试。第一版只回复“白鹭初稿”，"
                                            "若收到用户退回依据，请核对原文后按最新退回要求给出修订版。",
                               "acceptance": ["首版记录白鹭初稿，返工版保留旧稿并落实明确退回要求。"]})["task_id"]
    dispatch = {"project_id": project, "task_id": task, "employee_id": employees[0]}
    request = str(uuid.uuid4())
    first_id = call("task.dispatch", dispatch, request)["execution_id"]
    if first_id != call("task.dispatch", dispatch, request)["execution_id"]:
        raise RuntimeError("replayed dispatch created a different execution")
    first = poll(project, task, first_id, employees[0], "codex")
    initial = artifact(project, task, first)
    if "白鹭初稿" not in initial["text"]:
        raise RuntimeError(f"Codex execution {first_id} produced no expected marker")
    print("Codex 原生交付已读回。", flush=True)
    call("task.review", {"project_id": project, "task_id": task, "execution_id": first_id,
                         "artifact_id": first["artifact"]["id"], "version": first["artifact"]["version"],
                         "outcome": "returned", "note": "原文必须含“白鹭初稿”。返工版请只回复“白鹭初稿；补充验收项：联通37”。"})
    second_id = call("task.dispatch", {"project_id": project, "task_id": task,
                                       "employee_id": employees[1]})["execution_id"]
    second = poll(project, task, second_id, employees[1], "antigravity")
    updated = artifact(project, task, second)
    if "白鹭初稿" not in updated["text"] or "联通37" not in updated["text"]:
        raise RuntimeError(f"Antigravity execution {second_id} omitted the previous work or updated criterion")
    if first["session_id"] == second["session_id"] or first["artifact"]["version"] == second["artifact"]["version"]:
        raise RuntimeError("continuation did not create distinct native and artifact identities")
    call("task.review", {"project_id": project, "task_id": task, "execution_id": second_id,
                         "artifact_id": second["artifact"]["id"], "version": second["artifact"]["version"],
                         "outcome": "accepted", "note": "初稿与退回要求均已核对。"})
    view = next(t for t in call("project.read", {"project_id": project})["tasks"] if t["id"] == task)
    if view["state"] != "accepted" or len(view["executions"]) != 2 or artifact(project, task, first) != initial:
        raise RuntimeError("signoff did not preserve the original result or execution history")
    evidence = {"checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "project_id": project, "task_id": task, "state": view["state"],
                "executions": [first, second]}
    (root / "evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    print(f"原生 Codex → Antigravity 接续及签收通过。证据 {root / 'evidence.json'}", flush=True)


if __name__ == "__main__":
    main()
