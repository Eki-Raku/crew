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


def instant(stamp):
    # UTC ISO timestamps sort by whole seconds, then precise fractional digits.
    seconds, _, fraction = stamp.removesuffix("Z").partition(".")
    return seconds, fraction.rstrip("0")


def verify_observation(observation):
    for gap in observation["gaps"]:
        require(gap["to"] is None or instant(gap["from"]) <= instant(gap["to"]),
                "Observation gap ends before it starts")


def verify_quota_window(sample):
    if "model" in sample:
        require(instant(sample["sampled_at"]) < instant(sample["valid_until"]),
                "A model quota window must end after the native sample time")


def verify_page(request, page, events):
    cursor = request["after_seq"]
    require(page["project_id"] == request["project_id"], "Page is from another project")
    require(len(page["events"]) <= request["limit"], "Page exceeds requested size")
    for row in page["events"]:
        cursor += 1
        require(row["project_id"] == page["project_id"] and row["seq"] == cursor,
                "Cursor skipped or repeated a sequence")
        if row["event"] == "observation.changed":
            verify_observation(row["data"])
        elif row["event"] == "resource.observed":
            verify_quota_window(row["data"])
        if cursor in events:
            require(row == events[cursor], "Page changed an existing event")
    require(page["next_seq"] == cursor, "Page advanced beyond its last event")
    require(page["events"] or not page["has_more"], "Empty page cannot signal progress")


def verify_trace(messages):
    # Each fixture describes one project. A snapshot can seed a mid-flight trace.
    requests, successes, events, event_ids = {}, {}, {}, set()
    active, steps, owners, recoveries = {}, {}, {}, {}
    bindings, ownership_requests = {}, {}
    executions = {}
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
            write = not message["op"].endswith(".read")
            replay = write and key in requests
            if replay:
                if pending == requests[key]:
                    require(message == successes[key], "Replay changed a committed result")
                else:
                    require(not message["ok"] and message["error"]["code"] == "idempotency_conflict",
                            "Changed payload reused a command key")
            elif write and message["ok"]:
                successes[key], requests[key] = message, pending
                if message["op"] in {"session.takeover", "session.handback"}:
                    session_id = args["session_id"]
                    require(session_id in bindings and session_id in owners, "No execution bound to the session")
                    require(owners[session_id]["owner_epoch"] == args["expected_epoch"], "Stale owner command")
                    ownership_requests[key] = (args["project_id"], session_id, bindings[session_id], args["expected_epoch"])
            pending = None
            if not message["ok"]:
                continue
            if message["op"] == "events.read":
                verify_page(args, data, events)
            if message["op"] == "project.read":
                require(args["project_id"] == data["project"]["id"], "Snapshot project mismatch")
                seq = data["through_seq"]
                for observation in data["observations"]:
                    verify_observation(observation)
                for session in data["sessions"]:
                    owners[session["id"]] = session
                for execution in data["executions"]:
                    executions[execution["id"]] = execution
                    if execution["state"] not in {"exited", "failed", "stopped"}:
                        active[execution["employee_id"]] = execution["id"]
                        if execution["session_id"] is not None:
                            bindings[execution["session_id"]] = execution["id"]
            continue
        require(pending is None, "Example event interrupted an unmatched request")
        seq += 1
        require(message["seq"] == seq and message["event_id"] not in event_ids, "Event sequence or identity reused")
        events[seq] = message
        event_ids.add(message["event_id"])
        name = message["event"]
        if name == "observation.changed":
            verify_observation(data)
        elif name == "resource.observed":
            verify_quota_window(data)
        elif name == "task.planned":
            steps[data["id"]] = {step["id"]: step for step in data["steps"]}
        elif name == "execution.reserved":
            run = data["execution"]
            require(run["employee_id"] not in active, "Employee already holds an execution")
            active[run["employee_id"]] = run["id"]
            executions[run["id"]] = run
        elif name == "execution.state" and data["state"] in {"exited", "failed", "stopped"}:
            active = {who: run for who, run in active.items() if run != data["execution_id"]}
        elif name == "execution.started" and data["session"]:
            session = data["session"]
            if session["id"] in owners:
                require(session == owners[session["id"]], "Reusing a session changed its owner or binding")
            owners[session["id"]] = session
            bindings[session["id"]] = data["execution_id"]
        elif name == "execution.reconciled":
            require(data["request_id"] in successes, "Recovery has no originating command")
            key = data["request_id"]
            if key in ownership_requests:
                project, session, execution, epoch = ownership_requests[key]
                require(requests[key]["op"] == "session.handback" and
                        (message["project_id"], data["session_id"], data["execution_id"], data["owner_epoch"])
                        == (project, session, execution, epoch + 1), "Recovery refers to a different handback")
            else:
                args = requests[key]["data"]
                require(requests[key]["op"] == "execution.reconcile"
                        and (args["project_id"], args["execution_id"]) == (message["project_id"], data["execution_id"]),
                        "Recovery refers to a different execution")
            recoveries[key] = data
        elif name == "session.owner":
            previous = owners[data["session_id"]]
            require(data["owner_epoch"] == previous["owner_epoch"] + 1, "Owner epoch skipped or repeated")
            require(data["request_id"] in successes, "Ownership update has no triggering request")
            key = data["request_id"]
            require(key in ownership_requests, "Owner event has no matching owner operation")
            project, session, execution, epoch = ownership_requests[key]
            require((project, session, execution) == (message["project_id"], data["session_id"], bindings[data["session_id"]]),
                    "Owner event uses a changed session binding")
            transition = (previous["owner"], data["owner"], requests[key]["op"])
            require(transition in {("automation", "human", "session.takeover"),
                                   ("human", "reconciling", "session.handback"),
                                   ("reconciling", "automation", "session.handback")},
                    "Unexpected owner transition")
            require(previous["owner_epoch"] == epoch + (data["owner"] == "automation"),
                    "Owner receipt is from a different epoch")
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
        elif name == "task.reviewed":
            step = data["step"]
            accepted = data["outcome"] == "accepted"
            expected_state, expected_proof = ("succeeded", "passed") if accepted else ("failed", "failed")
            run = executions.get(step["execution_id"])
            require(run is None or run["task_id"] == data["task_id"], "Review names another task's execution")
            require(step["state"] == expected_state and any(
                proof["artifact"] == step["input"] and proof["outcome"] == expected_proof
                and proof["source"] == message["source"] for proof in step["evidence"]),
                "Review outcome and product do not match the desktop evidence")
        elif name == "case.employee_claimed":
            claim = data["claim"]
            run = executions.get(data["execution_id"])
            require(run is None or (run["task_id"], run["employee_id"]) == (claim["task_id"], claim["employee_id"]),
                    "Acknowledgement names another task or employee")
            require(message["source"] == {"kind": "native", "ref": claim["evidence"]["session_id"]},
                    "Acknowledgement did not come from its native session")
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


def verify_journal_examples(validator, rows):
    tokens, cumulative, window, claim, review, source_failure, host_failure, offline_failure = rows
    accepted, rejected = 0, 0

    def changed(base, path, value, *, valid=False, remove=False):
        nonlocal accepted, rejected
        row = deepcopy(base)
        parent = row
        for key in path[:-1]:
            parent = parent[key]
        if remove:
            del parent[path[-1]]
        else:
            parent[path[-1]] = value
        require(validator.is_valid(row) == valid, f"Unexpected schema result for {base['event_id']} {path} = {value!r}")
        accepted += valid
        rejected += not valid

    meter = ("data", "meter")
    breakdown = (*meter, "token_breakdown")
    reset = (*meter, "window")
    evidence = ("data", "claim", "evidence")
    for path, value in (
        (meter, None), ((*meter, "credential"), "unexpected"), ((*meter, "account_ref"), None),
        (("data", "model"), "model-name"), (("data", "valid_until"), "2026-12-05T06:00:00Z"),
        (("data", "measure"), "credits"), (("data", "unit"), "credits"), (("data", "scope"), "remaining"),
        (("data", "value"), -1), (("data", "value"), 2.5), (("data", "value"), 9007199254740992),
        (("data", "estimated"), True), ((*meter, "binding_revision"), 0), ((*meter, "sample_offset"), "-00:00"),
        ((*breakdown, "input"), 3), ((*breakdown, "input_semantics"), "unknown"), ((*breakdown, "output_includes_reasoning"), "unknown"),
    ):
        changed(tokens, path, value)
    changed(tokens, (*meter, "source"), None, remove=True)
    for field in ("fresh_input", "cache_read", "cache_write", "output", "input_semantics", "output_includes_reasoning"):
        changed(tokens, (*breakdown, field), None, remove=True)
    for field in ("fresh_input", "cache_read", "cache_write", "output"):
        for value in (-1, 0.25, 9007199254740992, True):
            changed(tokens, (*breakdown, field), value)
        changed(tokens, (*breakdown, field), None, valid=True)
    permit_with_meter = deepcopy(window)
    permit_with_meter["data"].update(model="model-name", valid_until="2026-12-05T06:00:00Z")
    require(not validator.is_valid(permit_with_meter), "Accepted a legacy permit with a display meter")
    rejected += 1
    changed(tokens, ("data", "value"), 9007199254740991, valid=True)
    changed(tokens, ("data", "value"), None, valid=True)
    changed(tokens, ("data", "sampled_at"), None)
    changed(tokens, (*meter, "model"), None)
    usage = deepcopy(tokens)
    usage["data"]["request_usage"] = {"employee_id": "employee-fixture", "native_session_id": "native-session-fixture"}
    usage["occurred_at"] = usage["data"]["sampled_at"]
    changed(usage, (*meter, "model"), None, valid=True)
    changed(usage, (*meter, "model"), None, remove=True)
    changed(usage, ("data", "request_usage", "employee_id"), None, remove=True)
    changed(usage, ("data", "request_usage", "native_session_id"), None, remove=True)
    changed(usage, ("data", "scope"), "cumulative")
    changed(usage, ("data", "sampled_at"), None)
    changed(usage, ("occurred_at",), None)
    undated_usage = deepcopy(usage)
    undated_usage["occurred_at"] = None
    undated_usage["data"]["sampled_at"] = None
    undated_usage["data"]["meter"].pop("sample_offset", None)
    undated_usage.pop("source_offset", None)
    undated_usage.pop("time_basis", None)
    changed(undated_usage, (*meter, "model"), None, valid=True)
    changed(cumulative, (*meter, "counter_id"), None, remove=True)
    changed(cumulative, (*meter, "estimate_method"), None, remove=True)
    changed(window, (*reset, "reset_time"), None, remove=True)
    changed(window, (*reset, "reset_offset"), "-00:00")
    changed(window, (*reset, "label"), None, remove=True)
    for value in (-0.1, 1.01):
        changed(window, ("data", "value"), value)
    for value in (None, 0, 1):
        changed(window, ("data", "value"), value, valid=True)
    outside_window = deepcopy(window)
    del outside_window["data"]["meter"]["window"]
    changed(outside_window, ("data", "value"), 2, valid=True)

    for value in ("+08:00", "Z", "-05:00"):
        changed(source_failure, ("source_offset",), value, valid=True)
    for value in ("-00:00", "+24:00", "+05:60", "UTC", None):
        changed(source_failure, ("source_offset",), value)
    changed(source_failure, ("source_offset",), None, remove=True, valid=True)
    changed(source_failure, ("occurred_at",), "2026-12-05T04:00:00+08:00")
    changed(offline_failure, ("time_basis",), "source")
    changed(offline_failure, ("source_offset",), "Z")
    changed(host_failure, ("occurred_at",), None, remove=True)
    changed(host_failure, ("time_basis",), "read_time")

    changed(claim, (*evidence, "at"), "2026-12-05T11:11:00+08:00", valid=True)
    changed(claim, (*evidence, "at"), "2026-12-05T03:11:00-00:00", valid=True)
    changed(claim, (*evidence, "at"), "2026-12-05T03:11:00")
    changed(claim, (*evidence, "source_offset"), "-00:00")
    changed(claim, (*evidence, "kind"), "inferred")
    changed(claim, (*evidence, "artifact_id"), None, remove=True)
    changed(claim, ("data", "claim", "state"), "pending")
    changed(claim, ("data", "claim", "event_seq"), claim["seq"], valid=True)
    changed(claim, ("data", "claim", "credential"), "unexpected")
    changed(claim, ("data", "execution_id"), None, remove=True)
    changed(review, ("data", "outcome"), "failed")
    changed(review, ("data", "step", "kind"), "review")
    changed(review, ("data", "step", "execution_id"), None)
    changed(review, ("data", "step", "input"), None)
    changed(review, ("data", "step", "actor_id"), None, valid=True)
    changed(review, ("data", "execution_id"), "run-review")
    changed(review, ("source", "ref"), "different-user")

    desktop_step = deepcopy(review)
    desktop_step["data"]["step"]["actor_id"] = None
    changed(desktop_step, ("data", "step", "evidence"), [])

    returned = deepcopy(review)
    returned["data"]["step"]["state"] = "failed"
    returned["data"]["step"]["evidence"][0]["outcome"] = "failed"
    returned["data"]["outcome"] = "returned"
    validator.validate(returned)
    verify_trace([*rows[:4], returned, *rows[5:]])
    accepted += 1
    for index, update in ((3, lambda row: row["source"].update(ref="other-session")),
                          (4, lambda row: row["data"].update(outcome="returned"))):
        wrong = deepcopy(rows)
        update(wrong[index])
        try:
            verify_trace(wrong)
        except ValueError:
            continue
        raise ValueError("Trace checker accepted unrelated review or acknowledgement evidence")
    print(f"MVP journal variants: {accepted} accepted, {rejected} rejected by schema, 2 rejected by trace checks")


def verify_mvp_quota(formats):
    schema = json.loads((ROOT / "mvp-quota.schema.json").read_text())
    Draft202012Validator.check_schema(schema)
    verify_ref(schema, schema)
    validator = Draft202012Validator(schema, format_checker=formats)
    fixtures = ROOT / "testdata" / "mvp-monitor"
    for filename in ("quota-status.response.json", "quota-status.antigravity.response.json",
                     "quota-history.response.json", "quota-history.machine.response.json",
                     "quota-machine.response.json"):
        fixture = json.loads((fixtures / filename).read_text())
        validator.validate(fixture)
        request, data = fixture["request"], fixture["response"]["data"]
        if request["op"] == "quota.machine.read":
            tools = data["tools"]
            duplicate = deepcopy(fixture)
            duplicate["response"]["data"]["tools"][0] = tools[1]
            require(not validator.is_valid(duplicate), "Accepted a duplicate machine tool")
            false_detection = deepcopy(fixture)
            false_detection["response"]["data"]["tools"][1].update(detected=False, detection="none")
            require(not validator.is_valid(false_detection), "Accepted readings for an undetected tool")
        else:
            require(data["channel_id"] == request["data"]["channel_id"], "Quota channel differs from its request")
            tools = [data]
            if "project_id" not in request["data"]:
                unknown = deepcopy(fixture)
                unknown["request"]["data"]["channel_id"] = "unknown"
                require(not validator.is_valid(unknown), "Accepted an unknown machine quota channel")
        for tool in tools:
            require(all(reading["channel_id"] == tool["channel_id"] for reading in tool["readings"]),
                    "Quota sample is from a different channel")


def verify_mvp_organization(formats):
    schema = json.loads((ROOT / "mvp-organization.schema.json").read_text())
    Draft202012Validator.check_schema(schema)
    verify_ref(schema, schema)
    validator = Draft202012Validator(schema, format_checker=formats)
    request_validator = validator.evolve(schema={"$ref": "#/$defs/Request"})
    fixtures = json.loads((ROOT / "examples" / "mvp-organization.json").read_text())
    monitor = ROOT / "testdata" / "mvp-monitor"
    add_channel = {key: json.loads((monitor / f"channel-add.{key}.json").read_text())
                   for key in ("request", "response")}
    workspace = {"request": {"op": "workspace.read", "data": {}},
                 "response": json.loads((monitor / "workspace-channels.response.json").read_text())}
    for exchange in [*fixtures["exchanges"], add_channel, workspace]:
        validator.validate(exchange)
        request, response = exchange["request"], exchange["response"]
        if response["ok"] and request["op"] == "channel.models":
            require(response["data"]["channel_id"] == request["data"]["channel_id"],
                    "Model catalog channel differs from its request")
        if response["ok"] and request["op"] == "channel.add":
            require(response["data"]["channel_id"] == request["data"]["app_id"],
                    "Added channel ID differs from its app ID")
        if response["ok"] and request["op"] == "workspace.read":
            data = response["data"]
            channels = {row["id"]: row["enabled"] for row in data["channels"] if row["id"] == row["provider"]}
            for entry in data["channel_catalog"]:
                require(entry["enabled"] == channels.get(entry["app_id"]),
                        "Channel catalog state differs from its default workspace channel")
            require(data["onboarding"]["channels_enabled"] == sum(row["enabled"] for row in data["channels"]),
                    "Onboarding count differs from enabled workspace channels")
        if response["ok"] and "request_id" in request:
            receipt = response["data"]
            for key in receipt.keys() & request["data"].keys():
                require(receipt[key] == request["data"][key], f"Incorrect {key} in {request['op']} receipt")
    for request in fixtures["invalid_requests"]:
        require(not request_validator.is_valid(request), f"Accepted invalid {request['op']} request")
    position = {"op": "position.create", "request_id": "prompt-limit",
                "data": {"group": "execution", "name": "审查", "prompt": "　" + "界" * 8000 + "\n"}}
    request_validator.validate(position)
    position["data"]["prompt"] = "界" * 8001
    require(not request_validator.is_valid(position), "Accepted a position prompt above the trimmed length limit")
    for exchange in fixtures["invalid_exchanges"]:
        require(not validator.is_valid(exchange), f"Accepted invalid {exchange['request']['op']} exchange")
    bad_workspace = deepcopy(workspace)
    bad_workspace["response"]["data"]["channel_catalog"][1]["enabled"] = False
    require(not validator.is_valid(bad_workspace), "Accepted an enabled flag for an unconnected channel")
    directory = {key: json.loads((monitor / f"employees.{key}.json").read_text())
                 for key in ("request", "response")}
    validator.validate(directory)
    criteria = directory["request"]["data"]
    require(all(any(team["team_id"] == criteria["team_id"] and team["group"] == criteria["group"]
                    for team in row["teams"]) for row in directory["response"]["data"]["employees"]),
            "Employee directory example contains employees outside the team group filter")
    validator.validate(json.loads((monitor / "employees.error.json").read_text()))
    for invalid_group in (None, "coordination", ""):
        bad = deepcopy(directory)
        member = bad["response"]["data"]["employees"][0]["teams"][0]
        if invalid_group is None:
            del member["group"]
        else:
            member["group"] = invalid_group
        require(not validator.is_valid(bad), "Accepted a membership without its derived group")
    overview = json.loads((monitor / "master-overview.response.json").read_text())
    validator.validate({"request": {"op": "master.overview.read", "data": {}}, "response": overview})
    result = overview["data"]
    teams = result["teams"]
    categories = ("total", "active", "waiting_review", "done")
    for counts in [result["solo"]["tasks"]] + [item["tasks"] for item in teams + result["projects"]]:
        require(counts["total"] == sum(counts[k] for k in categories[1:]), "Overview totals differ from state counts")
    for key in categories:
        require(sum(project["tasks"][key] for project in result["projects"]) ==
                result["solo"]["tasks"][key] + sum(team["tasks"][key] for team in teams),
                f"Overview counted {key} more than once or lost a task")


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
    verify_mvp_quota(formats)
    verify_mvp_organization(formats)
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
        if path.stem != "signoff":
            verify_trace(rows)
        traces[path.stem] = rows
        print(f"{path.name}: {len(rows)} messages")
    require(set(traces) == {"exceptions", "fixed", "loop", "onboarding", "recovery", "signoff", "channel-reverify", "provider-quota", "mvp-journal"}, "Missing example trace")
    verify_journal_examples(validator, traces["mvp-journal"])

    for field in ("model", "valid_until"):
        partial = deepcopy(traces["provider-quota"][0])
        del partial["data"][field]
        require(not validator.is_valid(partial), "Accepted partial native model quota")
    pooled = deepcopy(traces["provider-quota"][0])
    pooled["data"]["quota_group_id"] = "unverified-pool"
    require(not validator.is_valid(pooled), "Accepted a shared pool for a model observation")

    verify_onboarding(traces["onboarding"])
    verify_trace(traces["fixed"] + traces["signoff"])
    accepted = traces["signoff"][0]["data"]
    require(accepted == traces["signoff"][-1]["data"], "Signoff mismatch")
    goal = next(x["data"] for x in traces["fixed"] if x.get("event") == "goal.recorded")
    step = next(x["data"]["step"] for x in traces["fixed"] if x.get("event") == "step.recorded" and x["data"]["step"]["kind"] == "acceptance")
    item = accepted["items"][0]
    require(item["condition"] in goal["acceptance"] and item["artifact"] == step["input"] and
            item["evidence_id"] in {e["id"] for e in step["evidence"] if e["outcome"] == "passed"}, "Signoff lacks matching evidence")
    no_signature = deepcopy(traces["signoff"][0])
    no_signature["data"]["source"]["kind"] = "runner"
    require(not validator.is_valid(no_signature), "Runner self-signoff accepted")

    supplied_route = deepcopy(traces["channel-reverify"][0])
    supplied_route["data"]["executable_path"] = "/fixture/unverified"
    require(not validator.is_valid(supplied_route), "Accepted user-supplied route in reverify")
    claude_requests = [r for r in traces["channel-reverify"]
                      if r["kind"] == "request" and "model_value" in r["data"]]
    require({r["op"] for r in claude_requests} == {"channel.connect", "channel.reverify"},
            "Missing Claude model selection example")
    for request in claude_requests:
        for field in ("candidate_scope", "model_value"):
            partial = deepcopy(request)
            del partial["data"][field]
            require(not validator.is_valid(partial), "Accepted a partial Claude selection")
        for field in ("models", "model_evidence_scope", "resolved_model"):
            forged = deepcopy(request)
            forged["data"][field] = "client-claim"
            require(not validator.is_valid(forged), "Accepted client-supplied Claude proof")
        if request["op"] == "channel.connect":
            for key, value in (("app_id", "codex"), ("kind", "relay")):
                wrong_channel = deepcopy(request)
                wrong_channel["data"][key] = value
                require(not validator.is_valid(wrong_channel), "Accepted selection for another route")
            for kind in ("api", "relay"):
                custom = deepcopy(request)
                custom["data"].update(kind=kind, credential_ref="claude-profile:" + kind)
                require(validator.is_valid(custom), "Rejected selected local Claude profile")
                custom["data"]["kind"] = "subscription"
                require(not validator.is_valid(custom), "Accepted custom profile as a subscription")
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
    failed_replay = deepcopy(traces["fixed"])
    replies = [r for r in failed_replay if r.get("request_id") == "start-work" and r["kind"] == "response"]
    require(len(replies) == 2 and replies[0] == replies[1], "Missing exact replay positive example")
    del replies[1]["data"]
    replies[1].update(ok=False, error={"code": "unavailable", "detail": "Offline now."})
    wrong_execution = deepcopy(traces["recovery"])
    report = next(r["data"] for r in wrong_execution if r.get("event") == "execution.reconciled"
                  and r["data"]["decision"] == "continue_original")
    report["execution_id"] = "unrelated-run"
    bad_gap = deepcopy(traces["recovery"])
    gap = next(r["data"]["gaps"][0] for r in bad_gap if r.get("event") == "observation.changed")
    gap["from"], gap["to"] = "2026-01-02T10:00:01.000000002Z", "2026-01-02T10:00:01.000000001Z"
    for end in (None, gap["from"]):
        verify_observation({"gaps": [{**gap, "to": end}]})
    empty_window = deepcopy(traces["provider-quota"])
    empty_window[0]["data"]["valid_until"] = empty_window[0]["data"]["sampled_at"]
    for invalid in (bad_page, stale_owner, failed_replay, wrong_execution, bad_gap, empty_window):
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
    print("crew.v1 and MVP quota/organization: schema, local references, examples and rejection checks passed")


if __name__ == "__main__":
    main()
