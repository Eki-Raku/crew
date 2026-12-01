"""Interactive project, task and role views over the workspace command service."""
from datetime import datetime
import json
import os
from pathlib import Path
import shlex
from uuid import uuid4

from . import i18n
from .task_engine import LIVE
from .workspace_base import WorkspaceError

CLOSED_PHASES = frozenset(('completed', 'cancelled', 'archived', 'trashed', 'deleted'))
ALL_TASK_ACTIONS = frozenset((
    'dispatch', 'deliver', 'review', 'finish', 'request-changes', 'reconcile',
    'pause', 'resume', 'cancel', 'archive', 'restore', 'progress', 'policy',
))
PRIMARY_ACTIONS = frozenset(('dispatch', 'deliver', 'review', 'finish', 'resume', 'reconcile'))
RECONCILE_PHASES = frozenset(('dispatch_pending', 'needs_reconcile', 'cancelling'))

PHASE_LABELS = {
    'todo': ('To do', '待办'),
    'dispatch_pending': ('Dispatch pending', '待派发'),
    'working': ('Working', '工作中'),
    'waiting_review': ('Waiting review', '待评审'),
    'reviewing': ('Reviewing', '评审中'),
    'changes_requested': ('Changes requested', '待修订'),
    'waiting_acceptance': ('Waiting sign-off', '待签收'),
    'paused': ('Paused', '已暂停'),
    'needs_reconcile': ('Needs reconcile', '待核对'),
    'cancelling': ('Cancelling', '取消中'),
    'cancelled': ('Cancelled', '已取消'),
    'completed': ('Completed', '已完成'),
    'archived': ('Archived', '已归档'),
    'trashed': ('Trashed', '已移入回收站'),
    'deleted': ('Deleted', '已删除'),
}

RUN_STATE_LABELS = {
    'dispatch_pending': ('Dispatch pending', '待派发'),
    'running': ('Running', '运行中'),
    'stopped': ('Stopped', '已停止'),
    'failed': ('Failed', '已失败'),
    'unknown': ('Unknown', '状态待核对'),
    'cancelling': ('Cancelling', '取消中'),
    'cancelled': ('Cancelled', '已取消'),
    'delivered': ('Delivered', '已交付'),
    'reviewed': ('Reviewed', '已评审'),
    'superseded': ('Superseded', '已替代'),
}

ACTION_LABELS = {
    'dispatch': ('Dispatch task', '派发任务'),
    'deliver': ('Record delivery', '登记交付'),
    'review': ('Submit review', '登记评审'),
    'finish': ('Sign off & complete', '签收完成'),
    'request-changes': ('Request changes', '退回修改'),
    'reconcile': ('Reconcile run state', '核对运行状态'),
    'pause': ('Pause task', '暂停任务'),
    'resume': ('Resume task', '恢复任务'),
    'cancel': ('Cancel task', '取消任务'),
    'archive': ('Archive task', '归档任务'),
    'restore': ('Restore task', '还原任务'),
    'progress': ('Record progress', '记录进展'),
    'policy': ('Update task policy', '修改任务约束'),
}

STAGE_HINTS = {
    'todo': ('Dispatch to an execution role', '派发给执行角色'),
    'dispatch_pending': ('Wait for host start receipt, or reconcile run', '等待宿主启动回执，或核对运行状态'),
    'working': ('Wait for progress update or delivery', '等待进展更新或登记交付'),
    'waiting_review': ('Hand off to an independent reviewer', '转交独立评审角色'),
    'reviewing': ('Wait for reviewer verdict', '等待提交评审结论'),
    'changes_requested': ('Re-dispatch for revisions', '重新派发给执行角色修订'),
    'waiting_acceptance': ('Check delivery evidence, then sign off or request changes', '核对交付证据后签收或退回修改'),
    'paused': ('Resume once unblocked', '解除阻塞后恢复任务'),
    'needs_reconcile': ('Verify host run state before continuing', '先核对宿主实际运行状态'),
    'cancelling': ('Confirm host stopped via reconcile', '通过核对运行确认已停止'),
    'completed': ('Completed', '已完成'),
    'cancelled': ('Cancelled', '已取消'),
    'archived': ('Archived (can be restored)', '已归档（可还原）'),
    'trashed': ('Trashed (can be restored)', '已移入回收站（可还原）'),
    'deleted': ('Deleted (can be restored)', '已删除（可还原）'),
}

EVENT_LABELS = {
    'task.created': ('Created', '创建任务'),
    'attempt.dispatched': ('Dispatched', '派发尝试'),
    'attempt.started': ('Started', '开始运行'),
    'attempt.stopped': ('Stopped', '运行停止'),
    'attempt.failed': ('Failed', '运行失败'),
    'attempt.unknown': ('State unknown', '状态待核对'),
    'task.progress': ('Progress', '更新进展'),
    'task.delivered': ('Delivered', '登记交付'),
    'task.reviewed': ('Reviewed', '登记评审'),
    'task.accepted': ('Signed off', '用户签收'),
    'task.changes_requested': ('Changes requested', '退回修改'),
    'task.pause': ('Paused', '暂停任务'),
    'task.resume': ('Resumed', '恢复任务'),
    'task.cancel': ('Cancelled', '取消任务'),
    'task.reconcile': ('Reconciled', '核对运行'),
    'task.archived': ('Archived', '归档任务'),
    'task.restored': ('Restored', '还原任务'),
    'policy.updated': ('Policy updated', '更新约束'),
    'context.compacted': ('Compacted', '上下文压缩'),
    'context.compaction_unverified': ('Compaction unverified', '压缩待核对'),
    'context.compaction_warning': ('Compaction alert', '压缩提醒'),
}

ATTENTION_FILTERS = {'1': 'mine', '2': 'working', '3': 'waiting', '4': 'verify'}


def label(en, zh):
    return zh if i18n.LANG == 'zh' else en


def visible(value):
    value = str(value)
    return ''.join(char if char.isprintable() or char == '\n' else ' ' for char in value)


def terminal_fields(value):
    if isinstance(value, dict):
        return {key: terminal_fields(item) for key, item in value.items() if key not in {'avatar_url', 'avatar_data'}}
    if isinstance(value, list):
        return [terminal_fields(item) for item in value]
    return value


def report(value):
    print(visible(json.dumps(terminal_fields(value), ensure_ascii=False, indent=2)))


def phase_label(phase):
    pair = PHASE_LABELS.get(phase)
    return label(*pair) if pair else str(phase or '')


def run_state_label(state):
    pair = RUN_STATE_LABELS.get(state)
    return label(*pair) if pair else str(state or '')


def action_label(action, task=None):
    phase = (task or {}).get('phase')
    if action == 'reconcile' and (task or {}).get('reconcile_target') == 'legacy_import':
        return label('Verify legacy run', '核对旧运行')
    if action == 'dispatch' and phase == 'waiting_review':
        return label('Dispatch for review', '转交评审')
    if action == 'dispatch' and phase == 'changes_requested':
        return label('Re-dispatch for revision', '重新派发修订')
    pair = ACTION_LABELS.get(action)
    return label(*pair) if pair else action


def stage_hint(task):
    pair = STAGE_HINTS.get(task.get('phase'))
    return label(*pair) if pair else ''


def reconcile_attempts(task):
    active_id = task.get('active_attempt_id')
    return [
        attempt for attempt in task.get('attempts', [])
        if (attempt['attempt_id'] == active_id and task.get('phase') in RECONCILE_PHASES)
        or (attempt['attempt_id'] != active_id and attempt.get('run_state') in LIVE)
    ]


def local_time(value, with_year=False):
    if not value:
        return ''
    try:
        dt = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        if dt.tzinfo is not None:
            dt = dt.astimezone()
        return dt.strftime('%Y-%m-%d %H:%M' if with_year else '%m-%d %H:%M')
    except (ValueError, TypeError):
        return str(value)


def actor_name(task, role_names=None):
    actor = task.get('next_actor')
    if not actor:
        return '—'
    if actor.get('kind') == 'user':
        return label('You (user)', '我（用户）')
    rid = actor.get('id')
    participants = {r['role_id']: r['display_name'] for r in task.get('participants') or []}
    if rid in participants:
        return participants[rid]
    if role_names and rid in role_names:
        return role_names[rid]
    return rid[:8] if isinstance(rid, str) and rid else str(actor.get('kind', '—'))


def owner_name(task, role_names=None):
    rid = task.get('accountable_role_id')
    if not rid:
        return '—'
    participants = {r['role_id']: r['display_name'] for r in task.get('participants') or []}
    if rid in participants:
        return participants[rid]
    if role_names and rid in role_names:
        return role_names[rid]
    return rid[:8]


def available_actions(task):
    allowed = task.get('allowed_actions')
    if isinstance(allowed, list):
        items = [a.removeprefix('task.') for a in allowed if isinstance(a, str)]
        return [a for a in items if a in ALL_TASK_ACTIONS]
    phase = task.get('phase')
    actions = {
        'todo': ['dispatch', 'pause', 'cancel', 'archive'],
        'dispatch_pending': ['reconcile', 'pause', 'cancel'],
        'working': ['deliver', 'pause', 'cancel'],
        'waiting_review': ['dispatch', 'pause', 'cancel'],
        'reviewing': ['review', 'pause', 'cancel'],
        'changes_requested': ['dispatch', 'pause', 'cancel', 'archive'],
        'waiting_acceptance': ['finish', 'request-changes', 'pause', 'cancel', 'archive'],
        'paused': ['resume', 'cancel'],
        'needs_reconcile': ['reconcile', 'pause', 'cancel'],
        'cancelling': ['reconcile'],
        'completed': ['archive'],
        'cancelled': ['archive'],
        'archived': ['restore'],
        'trashed': ['restore'],
        'deleted': ['restore'],
    }.get(phase, [])
    if 'reconcile' not in actions and reconcile_attempts(task):
        actions.append('reconcile')
    if phase in PHASE_LABELS and phase not in CLOSED_PHASES and phase != 'cancelling':
        actions.append('policy')
    return actions


def format_task_brief(task, role_names=None, include_meta=False):
    phase = phase_label(task.get('phase'))
    who = actor_name(task, role_names)
    parts = [f"[{phase}] {task['title']}", f"{label('Next', '待行动')}: {who}"]
    blockers = (task.get('context') or {}).get('blockers')
    if blockers:
        text = ' / '.join(str(b) for b in blockers) if isinstance(blockers, list) else str(blockers)
        parts.append(f"{label('Blocked', '阻塞')}: {text}")
    elif not include_meta:
        hint = stage_hint(task)
        if hint:
            parts.append(hint)
    if include_meta:
        stamp = local_time(task.get('updated_at'))
        if stamp:
            parts.append(stamp)
        parts.append(task['task_id'][:8])
    return ' · '.join(parts)


def format_event(event, role_names=None):
    stamp = local_time(event.get('recorded_at') or event.get('occurred_at'), with_year=True)
    kind = event.get('type', '')
    pair = EVENT_LABELS.get(kind)
    title = label(*pair) if pair else kind
    payload = event.get('payload') or {}
    details = []
    if kind == 'attempt.dispatched':
        who = payload.get('display_name') or (role_names or {}).get(payload.get('role_id'), '')
        stage = payload.get('stage')
        stage_text = label('review', '评审') if stage == 'review' else label('implementation', '实施') if stage else ''
        if who:
            details.append(f"{who}" + (f" ({stage_text})" if stage_text else ''))
    elif kind == 'task.reviewed':
        verdict = payload.get('verdict')
        if verdict == 'pass':
            details.append(label('Pass', '通过'))
        elif verdict == 'changes':
            details.append(label('Changes requested', '退回修改'))
    elif kind == 'task.reconcile':
        disp = payload.get('disposition')
        if disp:
            details.append({
                'not_started': label('Confirmed not started', '已确认未启动'),
                'stopped': label('Confirmed stopped', '已确认停止'),
            }.get(disp, disp))
    elif kind == 'context.compacted':
        count = payload.get('observed_count')
        if count is not None:
            details.append(label(f"count={count}", f"累计 {count} 次"))
    for key in ('summary', 'reason', 'title'):
        val = payload.get(key)
        if val and (kind != 'task.created' or key == 'title'):
            details.append(str(val))
            break
    if kind == 'task.delivered' and payload.get('evidence'):
        ev = payload['evidence']
        ev_text = '; '.join(str(x) for x in ev) if isinstance(ev, list) else str(ev)
        details.append(f"{label('Evidence', '证据')}: {ev_text}")
        if payload.get('files'):
            details.append(f"{label('Files', '交付文件')}: " + ' · '.join(payload['files']))
    elif kind == 'task.progress':
        ctx = payload.get('context') or {}
        if ctx.get('next'):
            details.append(f"{label('Next', '下一步')}: {' / '.join(str(x) for x in ctx['next'])}")
        if ctx.get('blockers'):
            details.append(f"{label('Blocked', '阻塞')}: {' / '.join(str(x) for x in ctx['blockers'])}")
        if payload.get('evidence'):
            ev = payload['evidence']
            details.append(f"{label('Evidence', '证据')}: {'; '.join(str(x) for x in ev)}")
    body = ' · '.join(details) if details else ''
    return f"{stamp}  [{title}]" + (f"  {body}" if body else '')


def print_task_result(action, result, role_names=None, prior_task=None):
    title = result.get('title') or result.get('task_id', '')[:8]
    if action == 'create':
        header = label(f"Task created: {title}", f"已新建任务: {title}")
    else:
        caption = action_label(action, prior_task or result)
        header = label(f"{caption} — {title}", f"已完成「{caption}」: {title}")
    print(visible(header))
    print(visible(
        f"{label('Phase', '阶段')}: {phase_label(result.get('phase'))} (#{result.get('revision', '?')})   "
        f"{label('Next', '待行动')}: {actor_name(result, role_names)}"
    ))
    hint = stage_hint(result)
    if hint:
        print(visible(f"{label('Next step', '下一步')}: {hint}"))
    if result.get('attempt_id'):
        print(visible(f"{label('Attempt', '尝试')}: {result['attempt_id'][:8]}"))
    if result.get('deliverable_id') and action == 'deliver':
        print(visible(f"{label('Deliverable', '交付物')}: {result['deliverable_id'][:8]}"))
    summary = result.get('summary')
    if summary and summary != title:
        print(visible(f"{label('Summary', '摘要')}: {summary}"))
    launch = result.get('launch')
    if isinstance(launch, dict):
        state = launch.get('state') or ''
        detail = launch.get('detail') or ''
        print(visible(f"{label('Host launch', '宿主启动')}: {state}" + (f" · {detail}" if detail else '')))


def print_role_summary(role, prompt=None):
    group = label('Coordination', '协调组') if role.get('group_name', role.get('group')) == 'coordination' else label('Execution', '执行组')
    print(visible(f"{role['display_name']}  [{group} · {role['role_type']}]  #{role.get('revision', 1)}"))
    meta = [f"ID: {role['role_id'][:8]}", f"{label('Avatar', '头像')}: {role.get('avatar_id', '—')}"]
    if role.get('runtime_id'):
        meta.append(f"{label('Runtime', '执行端')}: {role['runtime_id'][:8]}")
    if role.get('scope'):
        meta.append(f"{label('Scope', '范围')}: {role['scope']}")
    print(visible(' · '.join(meta)))
    if prompt:
        overlay = prompt.get('overlay') or ''
        if overlay:
            print(visible(f"{label('Custom prompt', '自定义增量')}: {overlay}"))
        effective = (prompt.get('effective') or '').strip()
        if effective:
            preview = effective if len(effective) <= 240 else effective[:240] + '…'
            print(visible(f"{label('Effective prompt', '生效提示词')}: {preview}"))


def print_session_result(kind, result):
    if kind == 'bind':
        parts = [
            result.get('adapter'),
            result.get('native_id'),
            f"({result.get('state', 'unknown')})",
            (result.get('session_id') or '')[:8],
        ]
        print(visible(f"{label('Session bound', '会话已绑定')}: " + ' · '.join(p for p in parts if p)))
    elif kind == 'start_preview':
        if result.get('can_execute') is False:
            print(visible(result.get('reason') or result['error_code']))
            return
        parts = [result.get('adapter'), result.get('model') or label('default model', '默认模型'), result.get('workdir')]
        print(visible(f"{label('Ready to start new session', '待新建会话预览')}: " + ' · '.join(p for p in parts if p)))
    elif kind == 'start_exec':
        detail = result.get('detail') or ''
        print(visible(
            f"{label('New session requested', '已提交新建会话')}: {result.get('state', '')}" +
            (f" · {detail}" if detail else '')
        ))
    elif kind == 'open':
        status = label('Opened session', '已打开会话') if result.get('executed') else label('Session location', '会话定位信息')
        parts = [result.get('adapter'), result.get('native_id') or result.get('session_id'), result.get('workdir')]
        print(visible(f"{status}: " + ' · '.join(p for p in parts if p)))
        if result.get('reason'):
            print(visible(f"{label('Note', '说明')}: {result['reason']}"))
        argv = result.get('argv')
        if isinstance(argv, list) and argv:
            print(visible(f"{label('Resume command', '续接命令')}: {shlex.join(str(x) for x in argv)}"))


def print_routes(data):
    source = data.get('source') or label('builtin', '内置默认')
    print(visible(f"{label('Route source', '路由来源')}: {source}"))
    for item in data.get('items') or []:
        model = item.get('model') or label('default', '默认')
        effort = f" ({item['effort']})" if item.get('effort') else ''
        print(visible(f"  {item['type']}  ->  {item['adapter']} · {model}{effort}"))
    for issue in data.get('problems') or []:
        print(visible(f"  ! line {issue.get('line')}: {issue.get('type')} · {issue.get('reason')}"))


def print_route_explain(data):
    model = data.get('model') or label('default', '默认')
    effort = f" ({data['effort']})" if data.get('effort') else ''
    print(visible(f"{data.get('type', '')}  ->  {data.get('adapter', '—')} · {model}{effort}  [{data.get('source', '')}]"))
    candidates = data.get('candidates') or []
    if candidates:
        names = ', '.join(c.get('display_name') or c.get('role_id', '')[:8] for c in candidates)
        print(visible(f"{label('Candidates', '候选角色')}: {names}"))


def choose(rows, describe):
    for index, row in enumerate(rows, 1):
        print(f' {index:2}. {visible(describe(row)).replace(chr(10), " ")}')
    if not rows:
        print(label('No matching entries.', '暂无匹配记录。'))
        return None
    raw = input(label('Number (Enter to return) > ', '选择序号（回车返回）> ')).strip()
    if not raw:
        return None
    if not raw.isdecimal() or not 1 <= int(raw) <= len(rows):
        raise ValueError(label('Invalid selection', '序号无效'))
    return rows[int(raw) - 1]


def ask(en, zh, default=''):
    value = input(visible(label(en, zh)) + (f' [{visible(default)}]' if default else '') + ' > ').strip()
    return value or default


def role_title(role):
    return f"{role['display_name']} · {role['role_type']} · {role['role_id'][:8]}"


class Terminal:
    def __init__(self, service, path, project_id):
        self.service = service
        self.path = path or os.getcwd()
        self.project = None
        if project_id:
            self.project = service.call('project.resolve', {'project_id': project_id})
        else:
            try:
                self.project = service.call('project.resolve', {'path': self.path})
            except WorkspaceError as e:
                if e.code not in {'NOT_FOUND', 'PROJECT_NOT_FOUND', 'UNKNOWN_PROJECT'}:
                    raise

    def call(self, command, **values):
        if self.project:
            values.setdefault('project_id', self.project['project_id'])
        return self.service.call(command, values)

    def role_names(self):
        if not self.project:
            return {}
        return {r['role_id']: r['display_name'] for r in self.call('role.list')['items']}

    def projects(self):
        rows = self.service.call('project.list', {})['items']
        if not rows:
            print(label('No registered projects yet. Press + to register the current directory.',
                        '暂无已登记项目。请按 + 登记当前目录。'))
            return
        selected = choose(rows, lambda r: f"{r['name']} · {r['root']}")
        if selected:
            self.project = selected

    def register(self):
        path = ask('Project directory', '项目目录', self.path)
        params = {'path': str(Path(path).expanduser())}
        name = ask('Display name (optional)', '项目显示名（可选）')
        if name:
            params['name'] = name
        self.project = self.service.call('project.register', params)
        print(visible(f"{label('Registered project', '已登记项目')}: {self.project['name']} · {self.project['root']}"))

    def roles(self):
        rows = self.call('role.list')['items']
        coord = [r for r in rows if r.get('group', r.get('group_name')) == 'coordination']
        execs = [r for r in rows if r.get('group', r.get('group_name')) == 'execution']
        print(label(f'1 Coordination ({len(coord)})   2 Execution ({len(execs)})',
                    f'1 协调组 ({len(coord)})   2 执行组 ({len(execs)})'))
        group = {'1': 'coordination', '2': 'execution'}.get(input('> ').strip())
        if not group:
            return
        selected = choose(coord if group == 'coordination' else execs, role_title)
        if selected:
            self.role_settings(selected['role_id'])

    def role_settings(self, role_id):
        role = self.call('role.get', role_id=role_id)
        print_role_summary(role, self.call('role.prompt', role_id=role_id))
        action = ask('n Rename   p Custom prompt   a Avatar   r Runtime   t Assigned tasks   Enter Back',
                     'n 更名   p 自定义增量   a 头像   r 执行端   t 查看任务   回车返回')
        if action == 't':
            return self.tasks(role_id)
        field = {'n': 'display_name', 'p': 'overlay', 'a': 'avatar_id', 'r': 'runtime_id'}.get(action)
        if field == 'runtime_id':
            runtime = self.select_runtime()
            if runtime:
                updated = self.call('role.update', role_id=role_id, runtime_id=runtime['installation_id'],
                                    expected_version=role['revision'])
                print_role_summary(updated)
        elif field == 'avatar_id':
            avatar = choose(self.call('role.avatars')['items'], str)
            if avatar:
                updated = self.call('role.update', role_id=role_id, avatar_id=avatar, expected_version=role['revision'])
                print_role_summary(updated)
        elif field:
            value = ask('New value', '新值')
            if value or field == 'overlay':
                updated = self.call('role.update', role_id=role_id, expected_version=role['revision'], **{field: value})
                print_role_summary(updated)

    def select_runtime(self):
        return choose(self.call('runtime.list', probe=True)['items'],
                      lambda r: f"{r['adapter']} · {r['path']}")

    def create_role(self):
        group = ask('1 Coordination   2 Execution', '1 协调组   2 执行组', '2')
        if group not in {'1', '2'}:
            raise ValueError(label('Choose 1 or 2', '请选择 1 或 2'))
        group = 'coordination' if group == '1' else 'execution'
        role_type = ask('Role type', '角色类型', 'coordinator' if group == 'coordination' else 'implementer')
        names = self.call('role.names', group=group)['items']
        if names:
            print(visible(label('Suggested names: ', '推荐名字: ') +
                          '  '.join(n.get('name', n.get('display_name', '')) if isinstance(n, dict) else str(n)
                                    for n in names)))
        data = {'group': group, 'role_type': role_type,
                'scope': ask('Scope (project / global)', '角色范围（project / global）', 'project')}
        for field, en, zh in [('display_name', 'Name (Enter to assign)', '显示名（回车分配）'),
                              ('overlay', 'Custom prompt (optional)', '用户提示词增量（可选）')]:
            value = ask(en, zh)
            if value:
                data[field] = value
        avatar = choose(self.call('role.avatars')['items'], str)
        if avatar:
            data['avatar_id'] = avatar
        runtime = self.select_runtime()
        if runtime:
            data['runtime_id'] = runtime['installation_id']
        created = self.call('role.create', **data)
        print(visible(label('Role created:', '已创建角色:')))
        print_role_summary(created)

    def create_task(self):
        title = ask('Title', '任务标题')
        if not title:
            return
        data = {'title': title, 'goal': ask('Goal', '目标', title),
                'type': ask('Task type', '任务类型', 'backend_fix'),
                'workflow': ask('Workflow (simple / consultation / independent_review)',
                                '工作流（simple / consultation / independent_review）', 'simple')}
        review = data['workflow'] == 'independent_review'
        permitted = ('human', 'review') if review else ('delivery', 'human')
        mode = ask('Accept on ' + ' / '.join(permitted), '验收方式（' + ' / '.join(permitted) + '）', permitted[0])
        if mode not in permitted:
            raise ValueError(label('Select an acceptance mode for this workflow', '请选择当前工作流支持的验收方式'))
        data['acceptance_mode'] = mode
        acceptance = ask('Acceptance criterion', '验收条件')
        if acceptance:
            data['acceptance'] = [acceptance]
        role = choose(self.call('role.list')['items'], role_title)
        if role:
            data['accountable_role_id'] = role['role_id']
        created = self.call('task.create', **data)
        print_task_result('create', created, self.role_names())

    def tasks(self, role_id=None):
        names = self.role_names()
        state = ask('Filter: 1 Needs you  2 Working  3 Waiting  4 Verify  or phase (Enter for all)',
                    '筛选：1 等我处理  2 工作中  3 等待外部  4 待核对  或输入阶段名（回车全部）')
        query = {'role_id': role_id} if role_id else {}
        if state in ATTENTION_FILTERS:
            query['attention'] = ATTENTION_FILTERS[state]
        elif state:
            query['phase'] = state
        cursor = 0
        while cursor is not None:
            page = self.call('task.list', **query, after=cursor, limit=20)
            selected = choose(page['items'], lambda t: format_task_brief(t, names, include_meta=True))
            if selected:
                return self.task_view(selected['task_id'])
            cursor = page.get('next_cursor')
            if cursor is not None and ask('m Next page   Enter Back', 'm 下一页   回车返回') != 'm':
                return

    def task_view(self, task_id):
        while True:
            task = self.call('task.get', task_id=task_id)
            names = self.role_names()
            print(visible(f"\n{task['title']}  [{phase_label(task['phase'])}]  #{task['revision']}"))
            print(visible(
                f"{label('Owner', '责任角色')} {owner_name(task, names)}   "
                f"{label('Next', '待行动人')} {actor_name(task, names)}"
            ))
            hint = stage_hint(task)
            if hint:
                print(visible(f"{label('Suggested next step', '当前建议')}: {hint}"))
            summary = task.get('summary') or ''
            goal = task.get('goal') or ''
            if summary:
                print(visible(f"{label('Summary', '摘要')}: {summary}"))
            if goal and goal not in (summary, task.get('title')):
                print(visible(f"{label('Goal', '目标')}: {goal}"))
            context = task.get('context') or {}
            for field, title in [('next', label('Next steps', '下一步')), ('blockers', label('Blockers', '阻塞'))]:
                if context.get(field):
                    entries = context[field]
                    print(visible(title + ' · ' + (' · '.join(str(e) for e in entries)
                                                   if isinstance(entries, list) else str(entries))))
            if task.get('acceptance'):
                print(visible(label('Acceptance', '验收条件') + ' · ' + ' · '.join(str(a) for a in task['acceptance'])))
            delivery = task.get('latest_delivery')
            if delivery:
                ev = delivery.get('evidence') or []
                ev_text = ' · '.join(str(e) for e in ev)
                print(visible(
                    f"{label('Latest delivery', '最近交付')} · {delivery.get('summary', '')}" +
                    (f"  [{label('Evidence', '证据')}: {ev_text}]" if ev_text else '')
                ))
                if delivery.get('files'):
                    print(visible(label('Files', '交付文件') + ' · ' + ' · '.join(delivery['files'])))
            if task.get('reconcile_target') == 'legacy_import':
                source = task['reconcile_source']
                print(visible(f"{source['host']} · {source['legacy_task_id']} · {source['legacy_phase']} · {source['source']}"))
                self.legacy_sessions(task)
            active = task.get('active_attempt')
            if active:
                stage_text = label('review', '评审') if active.get('stage') == 'review' else label('implementation', '实施')
                st, rs = active.get('status') or '', active.get('run_state') or ''
                state_text = run_state_label(st) if st == rs or not rs else f"{run_state_label(st)} / {run_state_label(rs)}"
                launch = active.get('launch') or {}
                launch_text = f" · {label('launch', '启动')}:{launch['state']}" if launch.get('state') else ''
                print(visible(
                    f"{label('Active attempt', '当前尝试')} · {active.get('role_name') or active['role_id'][:8]} · "
                    f"{stage_text} · {state_text}{launch_text}"
                ))
            for comp in task.get('compactions') or []:
                if comp.get('warned'):
                    print(visible(label(
                        f"Compaction alert: session {comp['session_id'][:8]} observed {comp['observed_count']} (threshold {comp['threshold']})",
                        f"压缩提醒: 会话 {comp['session_id'][:8]} 已观测 {comp['observed_count']} 次（阈值 {comp['threshold']}）",
                    )))
            actions = available_actions(task)
            if any(a['attempt_id'] != task.get('active_attempt_id') for a in reconcile_attempts(task)):
                print(label(
                    'A previous attempt still holds its session. Verify the host has stopped, then use reconcile to release it.',
                    '先前尝试仍占用会话。确认对应宿主已停止后，可在 a 操作中选「核对运行状态」释放会话。',
                ))
            action_hint = f" ({action_label(actions[0], task)})" if actions and actions[0] in PRIMARY_ACTIONS else ''
            choice = ask(
                f'a Action{action_hint}   t Timeline   p Record progress   o Open session   b Bind/start session   r Role settings   d JSON   Enter Back',
                f'a 执行操作{action_hint}   t 时间线   p 记录进展   o 进入会话   b 绑定或新建会话   r 角色设置   d JSON详情   回车返回',
            )
            if not choice:
                return
            if choice == 't':
                self.timeline(task_id, names)
            elif choice == 'p':
                self.record_progress(task)
            elif choice == 'b':
                self.bind_session(task_id)
            elif choice in ('o', 'r'):
                attempt = choose(task.get('attempts', []),
                                 lambda a: f"{a.get('role_name') or a['role_id']} · {a.get('stage', '')} · {a['attempt_id'][:8]}")
                if attempt and choice == 'o':
                    print_session_result('open', self.call(
                        'session.open', task_id=task_id, role_id=attempt['role_id'],
                        attempt_id=attempt['attempt_id'], execute=True, terminal='current'))
                elif attempt:
                    self.role_settings(attempt['role_id'])
            elif choice == 'd':
                report(task)
            elif choice == 'a':
                try:
                    self.task_action(task, names)
                except (WorkspaceError, ValueError, OSError) as exc:
                    print(visible(str(exc)))
                    if isinstance(exc, WorkspaceError):
                        hint = {
                            'RECONCILE_REQUIRED': (
                                'Check which task holds the session. Once its host has stopped, reconcile that attempt from its task.',
                                '请查看占用该会话的任务。确认对应宿主已停止后，在该任务中核对具体尝试。',
                            ),
                            'VERSION_CONFLICT': (
                                'Review the refreshed task before retrying your decision.',
                                '任务已更新，请核对刷新后的任务再重新操作。',
                            ),
                            'STALE_DELIVERY': (
                                'Check the latest delivery and its files before retrying your decision.',
                                '请核对最新交付记录及文件，再决定签收或退回修改。',
                            ),
                        }.get(exc.code)
                        if hint:
                            print(label(*hint))

    def record_progress(self, task):
        attempt = task.get('active_attempt')
        if not attempt:
            print(label('Select a task with an active assignment.', '请选择已指派且正在执行的任务。'))
            return
        summary = ask('Progress summary', '阶段摘要')
        if not summary:
            return
        context = {}
        for field, en, zh in [('next', 'Next step', '下一步'), ('blockers', 'Blocker', '阻塞')]:
            value = ask(en + ' (Enter to keep, - to clear)', zh + '（回车保留，输入 - 清空）')
            if value:
                context[field] = [] if value == '-' else [value]
        evidence = ask('Evidence (optional)', '证据（可选）')
        result = self.call('task.progress', task_id=task['task_id'], expected_version=task['revision'],
                           attempt_id=attempt['attempt_id'], role_id=attempt['role_id'], session_id=attempt['session_id'],
                           policy_revision=task['policy_revision'], summary=summary, context=context,
                           evidence=[evidence] if evidence else [])
        print(visible(label('Progress recorded', '进展已记录') + ' · ' + result['summary']))

    def bind_session(self, task_id):
        role = choose(self.call('role.list')['items'], role_title)
        if not role:
            return
        runtime = self.select_runtime()
        if not runtime:
            return
        data = {'task_id': task_id, 'role_id': role['role_id'],
                'installation_id': runtime['installation_id'],
                'workdir': ask('Working directory', '工作目录', self.project['root'])}
        mode = ask('1 Bind existing   2 Start new', '1 绑定已有会话   2 新建会话', '1')
        if mode == '1':
            data['native_id'] = ask('Native session ID', '宿主会话 ID')
            data['state'] = ask('Observed state (unknown / idle / running / stopped)',
                                '已观察到的状态（unknown / idle / running / stopped）', 'unknown')
            print_session_result('bind', self.call('session.bind', **data))
        elif mode == '2':
            data['prompt'] = ask('Opening message', '首条消息')
            if data['prompt']:
                preview = self.call('session.start', **data)
                print_session_result('start_preview', preview)
                if preview.get('can_execute') is not True:
                    return
                if ask('Send this message and start? [y/N]', '发送消息并启动会话？[y/N]').lower() == 'y':
                    print_session_result('start_exec', self.call('session.start', **data, request_id=uuid4().hex, execute=True))

    def timeline(self, task_id, role_names=None):
        cursor = 0
        while True:
            page = self.call('task.events', task_id=task_id, after=cursor, limit=12)
            for event in page['items']:
                print(visible(format_event(event, role_names)))
            next_cursor = page.get('next_cursor')
            if not page['items'] or next_cursor is None or next_cursor == cursor or len(page['items']) < 12:
                return
            if not ask('m More   Enter Back', 'm 继续   回车返回'):
                return
            cursor = next_cursor

    def policy_changes(self, task):
        changes = {}
        goal = ask('New goal (Enter to keep)', '新目标（回车保留）')
        if goal:
            changes['goal'] = goal
        acceptance = ask('Acceptance criteria as a JSON list (Enter to keep)',
                         '验收条件 JSON 数组（回车保留，[] 清空）')
        if acceptance:
            changes['acceptance'] = json.loads(acceptance)
        for field, en, zh in [('scope', 'Scope', '授权范围'), ('context', 'Context', '任务上下文')]:
            current = task.get(field) or {}
            print(visible(f"{label(en, zh)} · {json.dumps(terminal_fields(current), ensure_ascii=False)}"))
            raw = ask('JSON object with fields to update (Enter to keep, prefix = to replace the whole object)',
                      '输入待修改字段的 JSON 对象（回车保留，前缀 = 表示替换整个对象）')
            if raw:
                replace = raw.startswith('=')
                updates = json.loads(raw[1:] if replace else raw)
                if not isinstance(updates, dict):
                    raise ValueError(label('Enter a JSON object', '请输入 JSON 对象'))
                changes[field] = updates if replace else {**current, **updates}
        return changes

    def legacy_sessions(self, task):
        try:
            sessions = self.call('session.list', task_id=task['task_id'])['items']
        except WorkspaceError as exc:
            print(visible(label('Session status unavailable', '无法获取会话状态') + ' · ' + str(exc)))
            return
        for session in sessions:
            print(visible(' · '.join(str(session[k]) for k in ('session_id', 'role_id', 'adapter', 'state'))))
            if session['state'] == 'unknown':
                print(label('Verify this session or choose a verified idle session.',
                            '请核实该会话，或选择另一条已核实空闲的会话。'))

    def select_reconcile_attempt(self, task):
        def describe(attempt):
            return ' · '.join((
                attempt.get('role_name') or attempt['role_id'],
                attempt['attempt_id'],
                f"{label('Session', '会话')} {attempt['session_id']}",
                run_state_label(attempt.get('run_state')),
            ))

        attempts = reconcile_attempts(task)
        if len(attempts) == 1 and attempts[0]['attempt_id'] == task.get('active_attempt_id'):
            print(visible(describe(attempts[0])))
            return attempts[0]
        return choose(attempts, describe)

    def task_action(self, task, role_names=None):
        actions = available_actions(task)
        if not actions:
            print(visible(label(
                f"No state transitions available in phase {phase_label(task.get('phase'))}.",
                f"当前阶段（{phase_label(task.get('phase'))}）暂无可执行的状态操作。",
            )))
            return
        print(visible(label(
            f"Available actions ({phase_label(task.get('phase'))}):",
            f"当前可用操作（阶段: {phase_label(task.get('phase'))}）:",
        )))
        for idx, action in enumerate(actions, 1):
            badge = label(' [recommended]', ' [推荐]') if idx == 1 and action in PRIMARY_ACTIONS else ''
            print(visible(f" {idx:2}. {action_label(action, task)} ({action}){badge}"))
        raw = ask('Number or action name (Enter to return)', '选择序号或输入英文动作（回车返回）')
        if not raw:
            return
        if raw.isdecimal():
            index = int(raw)
            if not 1 <= index <= len(actions):
                raise ValueError(label('Invalid selection', '序号无效'))
            name = actions[index - 1]
        else:
            name = raw.lower().removeprefix('task.')
            if name not in ALL_TASK_ACTIONS:
                raise ValueError(label('Invalid selection', '动作无效'))
            if name not in actions:
                allowed_text = ', '.join(f"{action_label(a, task)}({a})" for a in actions)
                print(visible(label(
                    f"Action '{name}' is unavailable in phase {phase_label(task.get('phase'))}. Available: {allowed_text}",
                    f"当前阶段（{phase_label(task.get('phase'))}）不可执行 {name}；当前可用: {allowed_text}",
                )))
                return
        if name == 'progress':
            return self.record_progress(task)
        data = {'task_id': task['task_id'], 'expected_version': task['revision']}
        if name == 'dispatch':
            is_review = task.get('phase') == 'waiting_review'
            try:
                route = self.call('route.explain', type='review' if is_review else task['type'])
                model = route.get('model') or label('default', '默认')
                print(visible(f"{label('Stage route', '当前阶段路由')}: {route.get('adapter', '—')} · {model}"))
            except WorkspaceError as exc:
                print(visible(f"{label('Route notice', '路由提示')}: {exc}"))
            delivered_roles = {
                a['role_id'] for a in task.get('attempts', [])
                if a.get('stage') == 'implementation' and a.get('status') == 'delivered'
            }
            def describe_role(r):
                tag = ''
                if is_review and r['role_id'] in delivered_roles:
                    tag = label(' [implemented — pick another reviewer]', ' [已实施，需换人评审]')
                return role_title(r) + tag
            role = choose(self.call('role.list')['items'], describe_role)
            if not role:
                return
            data['role_id'] = role['role_id']
            sessions = self.call('session.list', role_id=role['role_id'])['items']
            if not sessions:
                print(label('Use “Bind/start session” on this task to select a host conversation.',
                            '请在本任务的“绑定或新建会话”(b) 中先选定宿主对话。'))
                return
            adapters = {r['installation_id']: r['adapter'] for r in self.call('runtime.list')['items']}
            session = choose(
                sessions,
                lambda s: ' · '.join(p for p in (
                    s.get('adapter') or adapters.get(s.get('installation_id')),
                    s.get('native_id'),
                    s.get('state', 'unknown'),
                    s['session_id'][:8],
                ) if p),
            )
            if not session:
                return
            linked = self.call('session.list', role_id=role['role_id'], task_id=task['task_id'])['items']
            if not any(s['session_id'] == session['session_id'] for s in linked):
                self.call('session.bind', task_id=task['task_id'], role_id=role['role_id'],
                          installation_id=session['installation_id'], native_id=session['native_id'],
                          workdir=session['workdir'])
            data['session_id'] = session['session_id']
            data['launch'] = ask('Launch the host now? [y/N]', '立即启动宿主？[y/N]').lower() == 'y'
        elif name in {'deliver', 'review'}:
            data.update(attempt_id=task.get('active_attempt_id'), policy_revision=task['policy_revision'])
            active = next((a for a in task.get('attempts', []) if a['attempt_id'] == data['attempt_id']), {})
            for field in ('role_id', 'session_id'):
                if active.get(field):
                    data[field] = active[field]
            data['summary'] = ask('Summary', '摘要')
            if name == 'deliver':
                evidence = ask('Evidence', '验证证据')
                if evidence:
                    data['evidence'] = [evidence]
                files = ask('Delivery files relative to the session directory (optional, space-separated, quote paths with spaces)',
                            '交付文件（可选，相对于会话工作目录，空格分隔，含空格的路径请加引号）')
                if files:
                    data['files'] = shlex.split(files)
            else:
                verdict = ask('Verdict (1 pass / 2 changes)', '结论（1 通过 pass / 2 退回 changes）')
                data['verdict'] = {'1': 'pass', '2': 'changes'}.get(verdict, verdict)
                data['deliverable_id'] = ask('Deliverable ID', '交付物 ID', task.get('deliverable_id') or '')
        elif name in {'finish', 'request-changes'}:
            data['deliverable_id'] = task.get('deliverable_id')
            if not data['deliverable_id']:
                print(label('Current delivery is unavailable. Refresh the task and check its delivery history.',
                            '当前交付物不可用，请刷新任务并核对交付记录。'))
                return
            if name == 'finish':
                data['summary'] = ask('Acceptance summary', '签收说明', task.get('summary') or '')
            else:
                reason = ask('Reason for requesting changes (required)', '退回原因（必填）')
                if not reason:
                    print(label('Enter a reason to request changes.', '请填写退回原因后再提交。'))
                    return
                data['reason'] = reason
        elif name == 'policy':
            changes = self.policy_changes(task)
            if not changes:
                return
            data.update(changes)
            reason = ask('Reason for updating the policy (optional)', '变更原因（可选）')
            if reason:
                data['reason'] = reason
        elif name == 'reconcile' and task.get('reconcile_target') == 'legacy_import':
            if ask('Have you verified the old host has stopped? (y/N)', '已核实旧宿主停止？（y/N）').lower() != 'y':
                return
            reason = ask('Verification reason (required)', '核对说明（必填）')
            if not reason:
                return
            data.update(target='legacy_import', disposition='stopped', reason=reason)
        elif name == 'reconcile':
            attempt = self.select_reconcile_attempt(task)
            if not attempt:
                return
            data['attempt_id'] = attempt['attempt_id']
            data['session_id'] = attempt['session_id']
            if launch := attempt.get('launch'):
                print(visible(f"{launch['ticket_id']} · {data['session_id']} · revision {launch['revision']}"))
                data.update(expected_revision=launch['revision'],request_id=uuid4().hex)
                data['evidence'] = dict(native_target=ask('Verified native target','已核实的原生目标'),
                                        method=ask('Verification method','核实方式'),
                                        worker_disposition=ask('Worker disposition (exited / isolated)','持权 worker 处置（exited / isolated）'),
                                        observation=ask('Verified host outcome (stopped / not_started)','已核实的宿主结论（stopped / not_started）'))
            disp = ask('Host status (1 not_started / 2 stopped)', '宿主核对结果（1 已确认未启动 not_started / 2 已确认停止 stopped）')
            data['disposition'] = {'1': 'not_started', '2': 'stopped'}.get(disp, disp)
            reason = ask('Reason', '核对说明')
            if reason:
                data['reason'] = reason
        else:
            reason = ask('Reason', '说明')
            if reason:
                data['reason'] = reason
        result = self.call('task.' + name, **data)
        if data.get('target') == 'legacy_import':
            self.legacy_sessions(task)
        print_task_result(name, result, role_names or self.role_names(), prior_task=task)

    def settings(self):
        print(label('Compression reminders', '上下文压缩提醒'))
        scope = ask('Scope (project / global)', '设置范围（project / global）', 'project')
        if scope not in {'global', 'project'}:
            raise ValueError(label('Choose project or global', '请选择 project 或 global'))
        current = self.call('task.settings', scope=scope)
        caption = (label('Global threshold', '全局阈值') if scope == 'global' else
                   label('Effective project threshold', '当前项目生效阈值'))
        print(caption, current['threshold'])
        raw = ask('New threshold (0 disables, Enter to return)', '新阈值（0 关闭，回车返回）')
        if raw:
            updated = self.call('task.settings', scope=scope, threshold=int(raw))
            print(visible(f"{label('Updated', '已更新') + ' · ' + caption}: {updated['threshold']}"))

    def routes(self):
        action = ask('l List   e Explain   u Edit   b Bind source   i Initialize',
                     'l 查看   e 预览路由   u 编辑   b 绑定来源   i 初始化')
        if action == 'l':
            print_routes(self.call('route.list'))
        elif action == 'e':
            print_route_explain(self.call('route.explain', type=ask('Task type', '任务类型')))
        elif action in ('b', 'i'):
            path = ask('Route file', '路由文件')
            if path or action == 'i':
                print_routes(self.call('route.bind' if action == 'b' else 'route.init', **({'path': path} if path else {})))
        elif action == 'u':
            rules = self.call('route.list')
            selected = choose(rules['items'], lambda r: f"{r['type']} · {r['adapter']} · {r['model']}")
            if selected:
                data = {'type': selected['type'], 'expected_digest': rules['digest']}
                for field in ('adapter', 'model', 'effort'):
                    value = ask(field, field, selected.get(field) or '')
                    if value != (selected.get(field) or ''):
                        data[field] = value
                if len(data) > 2:
                    print_routes(self.call('route.update', **data))

    def command(self):
        """Expose all service operations without routing through a shell."""
        from .workspace_cli import execute, parse_command
        words = shlex.split(ask('Crew command, e.g. route list', '输入 Crew 命令，例如 route list'))
        if not words:
            return
        if words[0] in {'dashboard', 'tui'}:
            raise ValueError(label('Use the main CLI for this command', '请在主终端运行该命令'))
        try:
            cmd, params = parse_command(words)
        except SystemExit as error:
            if error.code:
                raise
            return
        if self.project:
            params.setdefault('project_id', self.project['project_id'])
        if cmd in ('session.ticket-wake','session.ticket-cancel','session.ticket-reconcile'):
            selector = {k: params[k] for k in ('project_id','kind','ticket_id','session_id') if k in params}
            status = self.service.call('session.ticket-status',selector)
            print(visible(f"{status['ticket_id']} · {status['session_id']} · revision {status['revision']}"))
            if ask('Apply this ticket action? [y/N]', '确认处理这张票据？[y/N]').lower() != 'y':
                return
            params.setdefault('expected_revision',status['revision'])
            params.setdefault('request_id',uuid4().hex)
        report(execute(self.service, cmd, params))

    def _home_overview(self):
        if not self.project:
            projects = self.service.call('project.list', {})['items']
            print(visible(f"\nCrew  /  {label('No project selected', '未选择项目')}"))
            if not projects:
                print(visible(f"{label('Current directory is not registered', '当前目录尚未登记项目')}: {self.path}"))
                print(visible(label(
                    'Next: press + to register this directory (then add roles and tasks).',
                    '下一步: 按 + 登记当前目录，登记后再创建角色和新建任务。',
                )))
                print(label('+ Register project   p Projects   c Command   q Exit',
                            '+ 登记项目   p 切换项目   c 命令   q 退出'))
            else:
                print(visible(label(
                    f"Current directory is not linked to a project ({len(projects)} registered).",
                    f"当前目录未关联已登记项目（已有 {len(projects)} 个项目）。",
                )))
                print(visible(label(
                    'Next: press p to select an existing project, or + to register this directory.',
                    '下一步: 按 p 选择已有项目，或按 + 登记当前目录。',
                )))
                print(label('p Projects   + Register project   c Command   q Exit',
                            'p 切换项目   + 登记项目   c 命令   q 退出'))
            return [], bool(projects)

        roles = self.call('role.list')['items']
        names = {r['role_id']: r['display_name'] for r in roles}
        page = self.call('task.overview')
        closed_count = page['closed_count']
        print(visible(f"\nCrew  /  {self.project['name']}"))

        if page['active_count']:
            summary_parts = [
                f"{label(en, zh)} {count}"
                for count, en, zh in (
                    (page['mine'], 'Needs you', '等我处理'),
                    (page['verify'], 'Verify', '待核对'),
                    (page['handoff'], 'Ready to dispatch', '待派发/评审'),
                    (page['working'], 'Working', '工作中'),
                    (page['waiting'], 'Waiting', '等待外部'),
                ) if count
            ]
            if summary_parts:
                print(visible(' · '.join(summary_parts) + label('   (enter a number to open)', '   （输入序号可直接进入任务）')))
            shown = page['items']
            for idx, task in enumerate(shown, 1):
                print(f" {idx:2}. {visible(format_task_brief(task, names)).replace(chr(10), ' ')}")
            if page['active_count'] > 5:
                print(visible(label('  ... press t to view all tasks', '  … 更多任务请按 t 查看全部')))
        else:
            shown = []
            if not roles and not closed_count:
                print(visible(label(
                    'Project is ready with no roles or tasks yet. Next: press a to add a role, or n to create a task.',
                    '项目已就绪，暂无角色和任务。下一步: 按 a 创建角色，或按 n 新建任务。',
                )))
            else:
                coord = sum(1 for r in roles if r.get('group', r.get('group_name')) == 'coordination')
                execs = len(roles) - coord
                done_hint = label(f' ({closed_count} closed)', f'（另有 {closed_count} 项已结束，按 t 查看）') if closed_count else ''
                print(visible(label(
                    f"No active tasks{done_hint}. Roles: {coord} coordination · {execs} execution. Press n to create a task.",
                    f"暂无进行中任务{done_hint}。角色: 协调组 {coord} · 执行组 {execs}。按 n 新建任务。",
                )))

        print(label('p Projects   + Register project   t Tasks   n New task   r Roles   a New role   v Routes   s Reminders   c Command   q Exit',
                    'p 切换项目   + 登记项目   t 任务   n 新建任务   r 角色   a 新建角色   v 路由   s 压缩提醒   c 命令   q 退出'))
        return shown, True

    def run(self):
        while True:
            home_tasks, has_projects = self._home_overview()
            choice = input('> ').strip().lower()
            if choice in {'q', '0'}:
                return {'status': 'closed'}
            try:
                if choice == 'p':
                    self.projects()
                elif choice == '+':
                    self.register()
                elif choice == 'c':
                    self.command()
                elif not self.project:
                    if has_projects:
                        self.projects()
                    else:
                        print(visible(label(
                            'No registered project yet. Press + to register the current directory first.',
                            '当前尚无已登记项目，请先按 + 登记当前目录。',
                        )))
                elif choice.isdecimal() and 1 <= int(choice) <= len(home_tasks):
                    self.task_view(home_tasks[int(choice) - 1]['task_id'])
                elif choice == 't':
                    self.tasks()
                elif choice == 'n':
                    self.create_task()
                elif choice == 'r':
                    self.roles()
                elif choice == 'a':
                    self.create_role()
                elif choice == 'v':
                    self.routes()
                elif choice == 's':
                    self.settings()
            except (WorkspaceError, ValueError, OSError) as exc:
                print(visible(str(exc)))
                if isinstance(exc,WorkspaceError) and exc.details:
                    report(exc.details)


def run(service, project_id=None, path=None):
    return Terminal(service, path, project_id).run()
