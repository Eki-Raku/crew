"""Read version-specific Codex V2 rollout evidence without importing chat text."""

import json
from pathlib import Path

from . import core, hosts


SOURCE = 'codex_v2_rollout'


def records(path):
    root = (core.home() / 'sessions').resolve()
    path = Path(path).expanduser().absolute()
    core.safe_path(path)
    if not path.resolve().is_relative_to(root) or path.suffix != '.jsonl' or not path.is_file():
        raise core.Error('Select a Codex JSONL rollout from the configured sessions directory')
    with path.open(encoding='utf-8') as stream:
        for line in stream:
            # A live rollout can end with a partial write. Reconcile again once flushed.
            if not line.endswith('\n'):
                break
            try:
                row = json.loads(line)
            except (ValueError, RecursionError):
                raise core.Error('Unsupported Codex rollout JSONL') from None
            if isinstance(row, dict) and isinstance(row.get('payload'), dict):
                yield row.get('type'), row['payload']


def metadata(path):
    first = next(records(path), None)
    if not first or first[0] != 'session_meta':
        raise core.Error('Codex rollout is missing its initial session metadata')
    return first[1]


def collect(path, session, slots, child_paths=()):
    meta = metadata(path)
    if meta.get('id') != session:
        raise core.Error('Codex parent rollout does not match this workflow session')
    by_name = {s['task_name']: s for s in slots if s.get('task_name')}
    source = meta.get('source')
    spawn = source.get('subagent', {}).get('thread_spawn', {}) if isinstance(source, dict) else {}
    parent_path = spawn.get('agent_path') or '/root'
    calls, outputs, starts, completed = {}, {}, {}, set()
    for record_type, p in records(path):
        if record_type == 'response_item' and p.get('type') == 'function_call':
            if p.get('namespace') != 'collaboration' or p.get('name') != 'spawn_agent':
                continue
            try:
                args = json.loads(p.get('arguments', ''))
            except (TypeError, ValueError):
                continue
            if not isinstance(args, dict):
                continue
            name, call_id = args.get('task_name'), p.get('call_id')
            slot = by_name.get(name) if isinstance(name, str) else None
            marker = '[crew-dispatch:' + slot['token'] + ']' if slot else None
            message = args.get('message')
            if (slot and isinstance(call_id, str) and 0 < len(call_id) <= 256
                    and ((isinstance(message, str) and message.split('\n', 1)[0] == marker)
                         or name.endswith(('_' + hosts.dispatch_suffix(slot['token']), '_' + slot['token'][:24]))
                         or slot.get('tool_use_id') == call_id)
                    and args.get('agent_type') == hosts.export().agent_name(slot['role'])
                    and args.get('model', slot['model']) == slot['model']
                    and args.get('reasoning_effort', slot['effort']) == slot['effort']):
                calls[call_id] = slot
        elif record_type == 'response_item' and p.get('type') == 'function_call_output':
            call_id = p.get('call_id')
            if isinstance(call_id, str):
                try:
                    output = json.loads(p.get('output', ''))
                except (TypeError, ValueError):
                    continue
                if isinstance(output, dict) and isinstance(output.get('task_name'), str):
                    outputs[call_id] = output
        elif record_type == 'event_msg' and p.get('type') == 'item_completed':
            item = p.get('item')
            if not isinstance(item, dict) or item.get('type') != 'SubAgentActivity':
                continue
            aid, agent_path = item.get('agent_thread_id'), item.get('agent_path')
            if not isinstance(aid, str) or not 0 < len(aid) <= 128 or not isinstance(agent_path, str):
                continue
            if item.get('kind') == 'started' and isinstance(item.get('id'), str):
                starts.setdefault(item['id'], set()).add((aid, agent_path, item.get('model'), item.get('reasoning_effort')))
            elif item.get('kind') == 'completed':
                completed.add((aid, agent_path))
    children = {}
    for child_path in child_paths:
        child = metadata(child_path)
        provenance = child.get('source')
        provenance = provenance.get('subagent', {}).get('thread_spawn', {}) if isinstance(provenance, dict) else {}
        if provenance.get('parent_thread_id') != session:
            raise core.Error('Codex child rollout does not belong to this workflow session')
        children[child['id']] = {**provenance, 'host_version': child.get('cli_version')}

    result = {}
    for call_id, slot in calls.items():
        matches = starts.get(call_id, set())
        if len(matches) != 1:
            continue
        aid, agent_path, model, effort = next(iter(matches))
        reply = outputs.get(call_id, {})
        if (agent_path != parent_path + '/' + slot['task_name']
                or reply.get('task_name') != agent_path
                or model != slot['model'] or effort != slot['effort']):
            continue
        child = children.get(aid, {})
        nickname = reply.get('nickname')
        if child.get('agent_path') == agent_path and child.get('agent_role') == hosts.export().agent_name(slot['role']):
            nickname = child.get('agent_nickname') or nickname
            receipt_host_version = child.get('host_version')
        else:
            receipt_host_version = None
        receipt = dict(tool_use_id=call_id, agent_id=aid, native_task_path=agent_path,
                       completed=(aid, agent_path) in completed, source=SOURCE,
                       parent_rollout_version=meta.get('cli_version'))
        if isinstance(receipt_host_version, str):
            receipt['child_host_version'] = receipt_host_version
        if isinstance(nickname, str) and nickname.strip():
            receipt['native_nickname'] = nickname.strip()[:120]
        prior = result.setdefault(slot['token'], [])
        prior.append(receipt)
    return {token: values[0] for token, values in result.items() if len(values) == 1}
