"""Validate the public contract and its example traces. Requires jsonschema 4.x."""

import argparse
from copy import deepcopy
from datetime import datetime
import json
from pathlib import Path
import sys

from jsonschema import Draft202012Validator, FormatChecker, ValidationError

ROOT = Path(__file__).resolve().parent


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify_ref(schema, node):
    if isinstance(node, list):
        for item in node:
            verify_ref(schema, item)
    if isinstance(node, dict):
        if "$ref" in node:
            target = node["$ref"]
            require(target.startswith("#/$defs/") and target[8:] in schema["$defs"],
                    f"Unresolved local reference {target}")
        for value in node.values():
            verify_ref(schema, value)


def verify_page(request, page, events):
    cursor = request["after_seq"]
    require(page["project_id"] == request["project_id"], "Page is from another project")
    require(len(page["events"]) <= request["limit"], "Page exceeds requested size")
    for row in page["events"]:
        cursor += 1
        require(row["project_id"] == page["project_id"] and row["seq"] == cursor,
                "Cursor skipped or repeated a sequence")
        if cursor in events:
            require(row == events[cursor], "Page changed an existing event")
    require(page["next_seq"] == cursor, "Page advanced beyond its last event")
    require(page["events"] or not page["has_more"], "Empty page cannot signal progress")


def verify_trace(messages):
    # Each fixture describes one project. A snapshot can seed a mid-flight trace.
    requests, successes, events, event_ids = {}, {}, {}, set()
    active, steps, owners, recoveries = {}, {}, {}, {}
    seq = 0
    pending = None
    for message in messages:
        kind = message["kind"]
        data = message.get("data", {})
        if kind == "request":
            require(pending is None, "Example is missing a response")
            pending = message
            continue
        if kind == "response":
            key = message["request_id"]
            require(pending is not None and (key, message["op"]) == (pending["request_id"], pending["op"]),
                    "Response does not match its request")
            args = pending["data"]
            if key in requests and pending != requests[key]:
                require(not message["ok"] and message["error"]["code"] == "idempotency_conflict",
                        "Changed payload reused a command key")
            elif message["ok"]:
                if key in successes:
                    require(message == successes[key], "Replay changed a command receipt")
                successes[key] = message
            requests.setdefault(key, pending)
            pending = None
            if not message["ok"]:
                continue
            if message["op"] == "events.read":
                verify_page(args, data, events)
            if message["op"] == "project.read":
                require(args["project_id"] == data["project"]["id"], "Snapshot project mismatch")
                seq = data["through_seq"]
                for session in data["sessions"]:
                    owners[session["id"]] = session
                for execution in data["executions"]:
                    if execution["state"] not in {"exited", "failed", "stopped"}:
                        active[execution["employee_id"]] = execution["id"]
            continue
        require(pending is None, "Example event interrupted an unmatched request")
        seq += 1
        require(message["seq"] == seq and message["event_id"] not in event_ids, "Event sequence or identity reused")
        events[seq] = message
        event_ids.add(message["event_id"])
        name = message["event"]
        if name == "task.planned":
            steps[data["id"]] = {step["id"]: step for step in data["steps"]}
        elif name == "execution.reserved":
            run = data["execution"]
            require(run["employee_id"] not in active, "Employee already holds an execution")
            active[run["employee_id"]] = run["id"]
        elif name == "execution.state" and data["state"] in {"exited", "failed", "stopped"}:
            active = {who: run for who, run in active.items() if run != data["execution_id"]}
        elif name == "execution.started" and data["session"]:
            session = data["session"]
            if session["id"] in owners:
                require(session == owners[session["id"]], "Reusing a session changed its owner or binding")
            owners[session["id"]] = session
        elif name == "execution.reconciled":
            require(data["request_id"] in successes, "Recovery has no originating command")
            recoveries[data["request_id"]] = data
        elif name == "session.owner":
            previous = owners[data["session_id"]]
            require(data["owner_epoch"] == previous["owner_epoch"] + 1, "Owner epoch skipped or repeated")
            require(data["request_id"] in successes, "Ownership update has no triggering request")
            if data["owner"] == "automation":
                report = recoveries[data["request_id"]]
                require(report["session_id"] == data["session_id"] and report["owner_epoch"] == previous["owner_epoch"]
                        and report["decision"] in {"continue_original", "already_done"},
                        "Automation resumed without matching reconciliation")
            owners[data["session_id"]] = {**previous, **{k: data[k] for k in ("owner", "owner_epoch")}}
        elif name == "session.input_receipt":
            owner = owners[data["session_id"]]
            require(data["request_id"] in successes and owner["owner"] == "automation"
                    and data["owner_epoch"] == owner["owner_epoch"], "Input did not match the current owner")
        elif name == "step.recorded" and data["step"]["state"] == "succeeded":
            plan = steps[data["task_id"]]
            step = data["step"]
            for dep in step["depends_on"]:
                require(plan[dep]["state"] == "succeeded", "Prerequisite lacks success evidence")
            if step["kind"] == "merge":
                approvals = [plan[dep] for dep in step["depends_on"]]
                require({a["kind"] for a in approvals} >= {"review", "acceptance"}
                        and all(a["input"] == step["input"] for a in approvals),
                        "Merge approvals do not cover this candidate")
            plan[step["id"]] = step
        elif name == "task.state" and data["state"] == "completed":
            require(all(step["state"] == "succeeded" for step in steps[data["task_id"]].values()),
                    "Task completed before its delivery steps")
    require(pending is None, "Trace ended before the response")


def verify_onboarding(rows):
    """Cross-check the cold start's commands, identity scopes, and final inventory."""
    first = rows[1]["data"]
    require(all(first[k] == [] for k in ("projects", "positions", "employees", "channels")),
            "Cold start must begin with an empty inventory")
    projects, positions, employees, channels = {}, {}, {}, {}
    seen = set()
    for request, response in zip(rows[::2], rows[1::2], strict=True):
        op, data = request["op"], request["data"]
        if not response["ok"]:
            require(op == "channel.enable" and data["channel_id"] not in channels,
                    "Discovered app unexpectedly identified a channel")
            continue
        if request["request_id"] in seen:
            continue
        seen.add(request["request_id"])
        if op == "channel.connect":
            channels[data["channel_id"]] = data
        elif op in {"controller.create", "employee.hire"}:
            config = data["config"]
            channel = channels.get(config["channel_id"])
            require(channel and channel["enabled"] and channel["app_id"] == config["harness"],
                    "Employee configuration does not match a connected channel")
            require(data["confirmation"]["kind"] == "user", "Missing user confirmation")
            if op == "controller.create":
                require(not employees, "Expected one system controller")
                positions[data["position_id"]] = None
            else:
                require(data["project_id"] in projects and positions[data["position_id"]] == data["project_id"],
                        "Hired employee and position belong to different projects")
            employees[data["employee_id"]] = data
        elif op == "project.create":
            require(employees and data["project_id"] not in projects, "Project creation lacks a system controller")
            projects[data["project_id"]] = data
            for position in data["positions"]:
                require(position["project_id"] == data["project_id"] and position["id"] not in positions,
                        "Invalid initial position scope")
                positions[position["id"]] = position["project_id"]
            require(all(p["parent_id"] in positions for p in data["positions"]), "Unknown parent position")
        elif op == "workspace.read":
            view = response["data"]
            require({c["id"] for c in view["channels"]} == set(channels), "Channel list disagrees with setup")
            require({p["id"] for p in view["projects"]} == set(projects), "Project list disagrees with setup")
            require({p["id"] for p in view["positions"]} == set(positions), "Position list disagrees with setup")
            require({e["id"] for e in view["employees"]} == set(employees), "Employee list disagrees with setup")
            for e in view["employees"]:
                origin = employees[e["id"]]
                require(e["config"] == origin["config"] and e["position_id"] == origin["position_id"]
                        and e["project_id"] == origin.get("project_id") and e["hiring_source"] == origin["confirmation"],
                        "Hired configuration, scope or decision changed")
    require(len(projects) == 1 and len(employees) >= 2, "Expected a project team after setup")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--discovery-stdin", action="store_true", help="also validate a native Scan result from stdin")
    args = parser.parse_args()
    schema = json.loads((ROOT / "v1.schema.json").read_text())
    Draft202012Validator.check_schema(schema)
    verify_ref(schema, schema)
    formats = FormatChecker()

    @formats.checks("date-time", raises=ValueError)
    def valid_timestamp(value):
        if isinstance(value, str):
            datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True

    validator = Draft202012Validator(schema, format_checker=formats)
    scan_validator = validator.evolve(schema={"$ref": "#/$defs/ApplicationList"})
    discovery = json.loads((ROOT / "examples/discovery.json").read_text())
    scan_validator.validate(discovery)
    traces = {}
    for path in sorted((ROOT / "examples").glob("*.jsonl")):
        rows = []
        for i, line in enumerate(path.read_text().splitlines(), 1):
            try:
                row = json.loads(line)
                validator.validate(row)
            except (ValueError, ValidationError) as exc:
                raise ValueError(f"{path.name}:{i}: {exc}") from exc
            rows.append(row)
        verify_trace(rows)
        traces[path.stem] = rows
        print(f"{path.name}: {len(rows)} messages")
    require(set(traces) == {"exceptions", "fixed", "loop", "onboarding", "recovery"}, "Missing example trace")

    verify_onboarding(traces["onboarding"])

    wrong_app = deepcopy(discovery)
    wrong_app[-1]["path"] = "/example/grok"
    wrong_date = deepcopy(next(m for m in traces["fixed"] if m["kind"] == "event"))
    wrong_date["occurred_at"] = "tomorrow"
    no_evidence = deepcopy(next(m for m in traces["loop"] if m.get("event") == "goal.sync" and m["data"]["status"] == "effective"))
    no_evidence["data"]["evidence"] = []
    wrong_op = deepcopy(traces["fixed"][0])
    wrong_op["op"] = "execution.dispatch"
    unconfirmed = deepcopy(next(row for row in traces["onboarding"]
                                if row["kind"] == "request" and row["op"] == "employee.hire"))
    del unconfirmed["data"]["confirmation"]
    for invalid in (wrong_app, wrong_date, no_evidence, wrong_op, unconfirmed):
        require(not validator.is_valid(invalid), "Schema accepted an invalid example")
    bad_page = deepcopy(traces["fixed"])
    bad_page[-1]["data"]["next_seq"] += 1
    stale_owner = deepcopy(traces["recovery"])
    for row in stale_owner:
        if row.get("event") == "execution.reconciled" and row["data"]["decision"] == "continue_original":
            row["data"]["owner_epoch"] -= 1
    for invalid in (bad_page, stale_owner):
        try:
            verify_trace(invalid)
        except ValueError:
            continue
        raise ValueError("Trace checker accepted an inconsistent recovery")
    wrong_project = deepcopy(traces["onboarding"])
    next(row for row in wrong_project if row["kind"] == "request" and row["op"] == "employee.hire")["data"]["project_id"] = "other"
    try:
        verify_onboarding(wrong_project)
    except ValueError:
        pass
    else:
        raise ValueError("Cold start accepted an employee in a different project")
    if args.discovery_stdin:
        scan_validator.validate(json.load(sys.stdin))
        print("Native discovery array: valid")
    print("crew.v1: schema, local references, examples and 8 rejection checks passed")


if __name__ == "__main__":
    main()
