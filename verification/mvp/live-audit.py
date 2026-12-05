#!/usr/bin/env python3
"""Verify real manager-to-worker delivery against the supplied synthetic Markdown fixture."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import time
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", required=True, type=Path)
    parser.add_argument("--root", required=True, type=Path, help="new isolated directory")
    parser.add_argument("--brief", required=True, type=Path)
    parser.add_argument("--workspace", required=True, type=Path, help="the synthetic audit input directory")
    parser.add_argument("--timeout", default=180, type=int)
    args = parser.parse_args()

    worker = args.worker.resolve(strict=True)
    root = args.root.absolute()
    brief = {"name": args.brief.name, "markdown": args.brief.read_text()}
    root.mkdir(mode=0o700)
    workspace = root / "中文 审查验收"
    shutil.copytree(args.workspace, workspace)
    machine = root / "machine"
    print(f"独立审查验收目录 {root}", flush=True)

    def call(op, **data):
        body = json.dumps({"op": op, "request_id": str(uuid.uuid4()), "data": data})
        proc = subprocess.run([str(worker), "mvp", str(machine)], input=body, text=True,
                              capture_output=True, check=True, timeout=20)
        result = json.loads(proc.stdout)
        if not result["ok"]:
            raise RuntimeError(f'{op}: {result["error"]["code"]} {result["error"]["message"]}')
        return result["data"]

    project = call("project.create", name="白鹭合成项目", directory=str(workspace))["project_id"]

    def op(operation, **data):
        return call(operation, project_id=project, **data)

    position = op("position.create", name="设计审查")["position_id"]
    manager = op("employee.save", name="项目经理", position_id=position,
                 channel_id="codex", model="gpt-6.2-sol", effort="low")["employee_id"]
    alpha = op("employee.save", name="权限审查", position_id=position,
               channel_id="codex", model="gpt-6.2-sol", effort="low")["employee_id"]
    beta = op("employee.save", name="隐私审查", position_id=position,
              channel_id="antigravity", model="gemini-4-hydrogen-high")["employee_id"]
    case_id = op("case.create", title="白鹭只读设计审查", manager_id=manager,
                 employee_ids=[alpha, beta], brief=brief)["case_id"]
    op("case.message", case_id=case_id, action="dispatch",
       text="现在结束沟通并派发。请用六节 Markdown，包含范围、原文引用、问题、影响、修正和验收。"
            "权限审查只阅读设计材料/工作台配置说明.md，隐私审查只阅读设计材料/日志约定.md。"
            "两份派单都使用工作台提供的只读原文快照，直接引用各自材料中的原句，不调用文件工具。")
    deadline = time.monotonic() + args.timeout
    while True:
        case = op("case.read", case_id=case_id)
        latest = case["turns"][-1]
        if case.get("plan"):
            break
        if latest["execution"]["state"] in {"failed", "unknown", "stopped"}:
            raise RuntimeError(f"manager failed: {latest['execution'].get('error')}")
        if case["state"] == "discussing" or time.monotonic() >= deadline:
            raise RuntimeError(f"manager did not publish a plan: {latest.get('questions') or latest.get('error')}")
        time.sleep(1)
    plan = case["plan"]
    if plan["trigger"] != "user_instruction" or case["brief"] != brief:
        raise RuntimeError("manager trigger or original task material changed")
    files = {alpha: "设计材料/工作台配置说明.md", beta: "设计材料/日志约定.md"}
    for a in plan["assignments"]:
        expected = files[a["employee_id"]]
        if a.get("input_files") != [expected] or [s["path"] for s in a.get("sources", [])] != [expected]:
            raise RuntimeError("manager did not freeze each worker's own material")
    print("真实经理已生成独立原文快照和两份派单。", flush=True)
    sent = op("case.dispatch", case_id=case_id, version=plan["version"])["assignments"]
    replay = op("case.dispatch", case_id=case_id, version=plan["version"])["assignments"]
    if any("error" in item for item in sent) or replay != sent:
        raise RuntimeError(f"dispatch rejected or did not reproduce its original receipt: {sent!r}")
    sessions = []
    work_root = machine / "crew-v1" / "project-runs" / hashlib.sha256(project.encode()).hexdigest()
    for assignment in sent:
        task_id = assignment["task_id"]
        deadline = time.monotonic() + args.timeout
        while True:
            task = next(t for t in op("project.read")["tasks"] if t["id"] == task_id)
            run = task["executions"][-1]
            if task["state"] == "awaiting_review" and run.get("artifact"):
                break
            if run["state"] in {"failed", "unknown", "stopped"} or time.monotonic() >= deadline:
                raise RuntimeError(f"worker {run['channel_id']} did not deliver: {run.get('error', run['state'])}")
            time.sleep(1)
        if run["id"] != assignment["execution_id"] or run["employee_id"] != assignment["employee_id"]:
            raise RuntimeError("worker execution changed identity")
        claim = run["claim"]
        if claim["state"] != "claimed" or claim["evidence"]["session_id"] != run["session_id"]:
            raise RuntimeError("native worker response did not establish the employee acknowledgement")
        events = [json.loads(line) for line in (work_root / run["id"] / "events.jsonl").read_text().splitlines()]
        kinds = [item["type"] for item in events]
        if not kinds.index("employee_claimed") < kinds.index("work_phase_started") < kinds.index("delivered"):
            raise RuntimeError(f"claim and delivery occurred out of order: {kinds}")
        if kinds.count("upstream_started") != 1 or kinds.count("work_phase_started") != 1:
            raise RuntimeError("the same assignment was started again")
        output = op("artifact.read", task_id=task_id, execution_id=run["id"], artifact_id=run["artifact"]["id"])
        own, other = ("工作台配置说明", "日志约定") if run["employee_id"] == alpha else ("日志约定", "工作台配置说明")
        if own not in output["text"] or other in output["text"]:
            raise RuntimeError(f"worker {run['channel_id']} output did not cite its own scoped document")
        sessions.append(run)
        print(f"{run['channel_id']} 已在同一原生会话先领取并读取本人材料，再实际交付。", flush=True)
    evidence = {"case_id": case_id, "project_id": project, "trigger": plan["trigger"], "version": plan["version"],
                "manager_execution": latest["execution"], "worker_executions": sessions}
    (root / "evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    print(f"真实经理分工与双渠道审查通过。证据 {root / 'evidence.json'}", flush=True)


if __name__ == "__main__":
    main()
