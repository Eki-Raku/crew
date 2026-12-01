"""Bind bounded host notifications to a registered workspace session."""

from contextlib import ExitStack
import json
import os
from pathlib import Path
import shlex
import sys

from . import core
from . import task_engine as tasks
from .workspace_migration import host_enabled


_ROLLOUT_BYTES = 512 * 1024


def receive(db, project_id, adapter, event, profile=None, *, begin_write, worker, deadline):
    name = event.get("hook_event_name")
    native_id = event.get("agent_id") or event.get("session_id")
    exact_id, installation_id = worker
    edit = name == "PreToolUse" and event.get("tool_name") == "apply_patch"
    if event.get("simulated") or not host_enabled(db, project_id, adapter):
        return {}
    if not native_id or not isinstance(native_id, str):
        return _deny("Verify the native session for this Crew edit and retry") if edit else {}
    if name not in {"PostCompact", "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse"}:
        return {}
    if name == "SessionEnd" and not exact_id:
        return {}
    sql = """SELECT DISTINCT s.session_id,i.profile_dir FROM sessions s JOIN runtimes i USING(installation_id)
             JOIN session_links l USING(session_id)
             WHERE l.project_id=? AND i.adapter=? AND s.native_id=?"""
    args = [project_id, adapter, native_id]
    if installation_id:
        sql += " AND i.installation_id=?"
        args.append(installation_id)
    elif profile:
        sql += " AND i.profile=?"
        args.append(profile)
    sessions = db.execute(sql, args).fetchall()
    if len(sessions) != 1:
        if edit and (exact_id or len(sessions) > 1):
            return _deny("The editing session does not match this Crew assignment")
        return {}
    sid, profile_dir = sessions[0]
    rollout_profile = profile_dir if adapter == "codex" else None
    args = [project_id, sid]
    sql = """SELECT a.*,t.phase,t.active_attempt_id FROM attempts a JOIN tasks t USING(task_id)
             WHERE t.project_id=? AND a.session_id=?"""
    if exact_id:
        sql += " AND a.attempt_id=?"
        args.append(exact_id)
    else:
        sql += " AND a.attempt_id=t.active_attempt_id"
    matches = db.execute(sql, args).fetchall()
    if len(matches) != 1:
        if edit and (exact_id or len(matches) > 1):
            return _deny("The editing session does not match this Crew assignment")
        if name == "PostCompact" and not exact_id:
            # At most one project was resolved. A shared session may have no active task.
            link = db.execute(
                "SELECT task_id FROM session_links WHERE session_id=? AND project_id=? LIMIT 1",
                (sid, project_id),
            ).fetchone()
            if link:
                return _compact(
                    db, {"project_id": project_id, "task_id": link[0], "session_id": sid},
                    event, native_id, rollout_profile, begin_write, deadline=deadline,
                )
        return {}
    attempt = matches[0]
    p = {
        "project_id": project_id,
        "task_id": attempt["task_id"],
        "session_id": sid,
        "attempt_id": attempt["attempt_id"],
    }
    if name == "SessionEnd":
        # Crew's child-process monitor owns its exit receipt until the process exits.
        managed = db.execute("SELECT 1 FROM runtime_launches WHERE attempt_id=?", (exact_id,)).fetchone()
        if not managed and attempt["run_state"] in tasks.LIVE:
            begin_write()
            tasks.handle(db, "task.observe", {**p, "type": "attempt.stopped", "source": "host_hook",
                                              "source_event_key": "session-end:" + exact_id})
        return {}
    if name == "PostCompact":
        recover_attempt = None
        if (
            not exact_id
            and db.execute("SELECT COUNT(*) FROM attempts WHERE session_id=?", (sid,)).fetchone()[0] > 1
        ):
            # In a reused native session an uncorrelated callback may belong to an earlier attempt.
            recover_attempt = p.pop("attempt_id")
        return _compact(db, p, event, native_id, rollout_profile, begin_write, recover_attempt, deadline=deadline)
    if attempt["attempt_id"] != attempt["active_attempt_id"] or attempt["phase"] in tasks.CLOSED:
        if exact_id and name == "PreToolUse" and event.get("tool_name") == "apply_patch":
            return _deny("This Crew attempt has already handed over its task")
        return {}
    if name == "PreToolUse" and event.get("tool_name") != "apply_patch":
        return {}
    task = tasks.get_task(db, p)
    sources = tasks.rule_snapshot(db, project_id, sid, deadline=deadline)
    packet = tasks.recovery(db, task, p, sources=sources)
    state = tasks.recovery_state(db, task, attempt, packet)
    if name == "PreToolUse":
        rejected = _gate(attempt, event, packet)
        if rejected:
            return rejected
        if not state["needs_recovery"]:
            return {}
    return _offer(db, task, p, name, event, packet, state, begin_write)


def _offer(db, task, p, name, event, packet, state, begin_write):
    full = (
        name == "SessionStart"
        or state["needs_recovery"]
        or state["offered_revision"] != task["policy_revision"]
        or packet["rule_sources_changed"]
    )
    large = tasks.large_recovery(task, packet)
    # Only these synchronous host boundaries can carry a complete inline receipt.
    delivered = full and not large and not packet["rule_sources_changed"] and name in {"PreToolUse", "SessionStart"}
    if not full:
        packet = {
            k: packet[k]
            for k in ("task_id", "attempt_id", "role_id", "phase", "policy_revision", "policy_digest")
        }
    elif large:
        packet = {
            k: packet[k]
            for k in (
                "task_id",
                "attempt_id",
                "role_id",
                "session_id",
                "phase",
                "policy_revision",
                "policy_digest",
            )
        }
        packet["read_full_before_continuing"] = True
    output = {"hookEventName": name, "additionalContext": f"Crew {tasks.dump(packet)}"}
    if not delivered:
        command = shlex.join([
            sys.executable, str(Path(__file__).resolve().parents[1] / "bin" / "crew"),
            "task", "recover", "--project-id", p["project_id"], "--task", p["task_id"],
            "--attempt", p["attempt_id"], "--session", p["session_id"], "--role", packet["role_id"],
        ])
        output["additionalContext"] += f"\nRead current constraints before continuing: {command}"
        if large:
            output["additionalContext"] += (
                "\nFor a manually opened session, run as the assigned worker with its session's --binding-id."
            )
    if name == "PreToolUse" and not delivered:
        output.update(
            permissionDecision="deny",
            permissionDecisionReason="Fetch the full Crew recovery packet from the assigned session before editing.",
        )
    if full:
        begin_write()
        tasks.add_event(
            db,
            task,
            "recovery.offered",
            {
                "policy_revision": packet["policy_revision"],
                "policy_digest": packet["policy_digest"],
                "delivered": delivered,
                "boundary": "compact" if name == "SessionStart" and event.get("source") == "compact" else name,
            },
            source="host_hook",
            attempt_id=p["attempt_id"],
            session_id=p["session_id"],
        )
        db.execute(
            """UPDATE recovery_status SET offered_revision=?,
            needs_recovery=CASE WHEN ? THEN 0 ELSE needs_recovery END WHERE attempt_id=?""",
            (task["policy_revision"], delivered, p["attempt_id"]),
        )
    return {"hookSpecificOutput": output}


def _identifier(value):
    return isinstance(value, str) and 0 < len(value) <= 200 and bool(value.strip())


def _rollout_compactions(profile_dir, native_id, event):
    """Read completed V2 compaction item IDs from the exact Codex hook turn."""
    turn_id, transcript = event.get("turn_id"), event.get("transcript_path")
    if not profile_dir or not _identifier(turn_id) or not isinstance(transcript, str):
        return []
    path = Path(transcript)
    root = Path(profile_dir) / "sessions"
    if not path.is_absolute() or not path.is_relative_to(root) or ".." in path.parts or path.suffix != ".jsonl":
        return []
    try:
        with core.directory_fd(path.parent) as parent:
            fd = core.open_regular_at(parent, path.name)
            with os.fdopen(fd, "rb") as file:
                info = os.fstat(file.fileno())
                header = file.readline(_ROLLOUT_BYTES)
                if not header.endswith(b"\n"):
                    return []
                meta = json.loads(header)
                if (
                    not isinstance(meta, dict) or meta.get("type") != "session_meta"
                    or not isinstance(meta.get("payload"), dict) or meta["payload"].get("id") != native_id
                ):
                    return []
                header_end = file.tell()
                tail_start = max(header_end, info.st_size - _ROLLOUT_BYTES)
                if tail_start > header_end:
                    file.seek(tail_start - 1)
                    first_complete = file.read(1) == b"\n"
                else:
                    first_complete = True
                file.seek(tail_start)
                tail = file.read(_ROLLOUT_BYTES).split(b"\n")
    except (core.Error, OSError, ValueError, RecursionError):
        return []

    keys = {}
    first_line = 0 if first_complete else 1
    for line in tail[first_line:-1]:
        try:
            row = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if not isinstance(row, dict) or row.get("type") != "event_msg":
            continue
        payload = row.get("payload")
        if (
            not isinstance(payload, dict)
            or payload.get("type") != "item_completed"
            or payload.get("thread_id") != native_id
            or payload.get("turn_id") != turn_id
        ):
            continue
        item = payload.get("item")
        if isinstance(item, dict) and item.get("type") == "ContextCompaction" and _identifier(item.get("id")):
            keys[f"codex:context_compaction:{item['id']}"] = None
    return list(keys)


def _compact(db, p, event, native_id, rollout_profile, begin_write, recover_attempt=None, *, deadline=None):
    explicit = event.get("compaction_id") or event.get("event_id")
    keys = [explicit] if _identifier(explicit) else _rollout_compactions(rollout_profile, native_id, event)
    trigger = event.get("trigger")
    with ExitStack() as stack:
        tasks.prepare_rule_read(db,p['project_id'],p['session_id'],stack,deadline=deadline,projection=True)
        begin_write()
        warning = None
        for key in keys or (None,):
            result = tasks.handle(
                db,
                "task.compact",
                {
                    **p,
                    "source": "host_hook",
                    "source_event_key": key,
                    "trigger": trigger if trigger in ("auto", "manual") else "unspecified",
                },
            )
            if recover_attempt and not result.get("duplicate"):
                tasks.require_recovery(db, recover_attempt)
            if result.get("warning"):
                warning = result["compaction"]["observed_count"]
    if warning is not None:
        return {"systemMessage": f"Crew observed {warning} context compactions in this session. Recover the current task constraints."}
    return {}


def _gate(a, event, packet):
    if (
        a["stage"] == "implementation"
        and a["phase"] == "working"
        and a["status"] == "running"
        and not packet.get("rule_sources_changed")
    ):
        allowed = packet["scope"].get("allowed_paths")
        if allowed is None:
            return {}
        if _patch_in_scope(event, packet["workdir"], allowed):
            return {}
        return _deny("The patch paths could not be verified inside this assignment's allowed paths")
    return _deny("The current Crew assignment, phase or rules do not permit this edit")


def _patch_in_scope(event, workdir, allowed):
    raw = event.get("tool_input")
    if isinstance(raw, dict):
        # Codex PreToolUse wraps the native patch text in "command".
        keys = raw.keys() & {"command", "patch", "input"}
        if len(keys) != 1 or ("command" in keys and (len(raw) != 1 or "cwd" not in event)):
            return False
        raw = raw[next(iter(keys))]
    if not isinstance(raw, str) or not isinstance(allowed, list) or not all(isinstance(x, str) for x in allowed):
        return False
    names = _patch_paths(raw)
    if not names:
        return False
    try:
        root = Path(workdir).resolve()
        cwd = event.get("cwd", workdir)
        if not isinstance(cwd, str) or not Path(cwd).is_absolute() or Path(cwd).resolve() != root:
            return False
        scopes = [
            (root / item).resolve()
            for item in allowed
            if item.strip() and not Path(item).is_absolute() and ".." not in Path(item).parts
        ]
        targets = [(root / path).resolve() for path in names]
    except (OSError, RuntimeError, ValueError):
        return False
    return all(
        target.is_relative_to(root) and any(target.is_relative_to(scope) for scope in scopes)
        for target in targets
    )


def _patch_paths(raw):
    # Python also strips these four control characters, unlike the native parser.
    if any(character in raw for character in "\0\x1c\x1d\x1e\x1f"):
        return []
    lines = raw.strip().replace("\r\n", "\n").split("\n")
    if lines[0].strip() != "*** Begin Patch" or lines[-1].strip() != "*** End Patch":
        return []
    headers = ("*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: ")
    names = []
    update = False
    for line in lines[1:-1]:
        # Codex treats leading spaces in update hunks as context lines.
        header = line.rstrip() if update else line.strip()
        marker = next((prefix for prefix in headers if header.startswith(prefix)), None)
        if marker:
            path = Path(header[len(marker):])
            if ".." in path.parts or (marker == headers[3] and not update):
                return []
            names.append(path)
            update = marker in (headers[1], headers[3])
        elif update and header == "*** End of File":
            continue
        elif not names or header.startswith("***") or (header and not line.startswith(("+", "-", " ", "@@"))):
            return []
    return names


def _deny(reason):
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }
