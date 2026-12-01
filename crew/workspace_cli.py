"""Machine-readable commands for the local Crew workspace."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import sys


class InputError(ValueError):
    pass


class CommandParser(argparse.ArgumentParser):
    def error(self, message):
        raise InputError(message)


# Keep each action's accepted inputs visible in the terminal help. The full
# application contract is also available through a JSON object (--file).
ACTIONS = {
    'project': {
        'list': '', 'register': 'path name', 'resolve': 'path', 'rebind': 'path',
    },
    'role': {
        'list': 'group include_archived', 'get': 'role_id', 'names': 'group', 'avatars': '',
        'create': 'group display_name avatar_id runtime_id overlay max_instances role_type scope template',
        'join': 'role_id', 'prompt': 'role_id effective',
        'update': 'role_id group display_name avatar_id runtime_id overlay max_instances archived expected_version template',
        'archive': 'role_id expected_version', 'rename': 'role_id display_name expected_version',
    },
    'route': {
        'list': '', 'explain': 'type role_id', 'bind': 'path', 'init': 'path',
        'update': 'type adapter model effort expected_digest',
    },
    'runtime': {
        'list': 'probe', 'register': 'adapter path profile profile_dir', 'probe': 'installation_id',
    },
    'session': {
        'list': 'task_id role_id', 'bind': 'task_id role_id installation_id native_id workdir state source',
        'ticket-list': 'kind session_id', 'ticket-status': 'kind ticket_id session_id',
        'ticket-cancel': 'kind ticket_id session_id expected_revision reason',
        'ticket-wake': 'kind ticket_id session_id expected_revision',
        'ticket-reconcile': 'kind ticket_id session_id expected_revision reason disposition evidence',
        'rebind': 'session_id installation_id native_id workdir expected_identity_rev reason',
        'start': 'task_id role_id installation_id prompt model effort workdir execute',
        'open': 'task_id role_id session_id attempt_id execute terminal',
    },
    'binding': {
        'bind': 'role_id session_id source', 'list': 'role_id',
    },
    'task': {
        'overview': '',
        'list': 'phase role_id attention search order limit after include_archived', 'get': 'task_id',
        'preview-file': 'task_id deliverable_id path',
        'events': 'task_id after limit',
        'create': 'title type goal workflow acceptance acceptance_mode accountable_role_id',
        'dispatch': 'task_id role_id session_id launch expected_version reason',
        'progress': 'task_id attempt_id role_id session_id summary evidence policy_revision expected_version',
        'deliver': 'task_id attempt_id role_id session_id summary evidence files policy_revision expected_version',
        'review': 'task_id attempt_id role_id session_id summary deliverable_id verdict policy_revision expected_version',
        'finish': 'task_id expected_version summary deliverable_id',
        'request-changes': 'task_id expected_version deliverable_id reason',
        'cancel': 'task_id expected_version reason', 'pause': 'task_id expected_version reason',
        'resume': 'task_id expected_version reason', 'archive': 'task_id expected_version reason',
        'restore': 'task_id expected_version reason',
        'observe': 'task_id attempt_id session_id type source_event_key source',
        'recover': 'task_id attempt_id role_id session_id',
        'compact': 'task_id attempt_id session_id source_event_key trigger',
        'policy': 'task_id expected_version reason acknowledge_rules expected_rules_digest',
        'settings': 'threshold scope', 'reconcile': 'task_id attempt_id session_id target expected_version reason disposition',
    },
    'workspace': {
        'upgrade': '', 'migrate': 'apply legacy_scope', 'activate': '', 'rollback': '', 'status': '', 'history': 'task_id kind',
    },
}

ALIASES = {
    'role_id': ('--role', '--role-id'), 'task_id': ('--task', '--task-id'),
    'session_id': ('--session', '--session-id'), 'attempt_id': ('--attempt', '--attempt-id'),
    'runtime_id': ('--runtime', '--runtime-id'), 'installation_id': ('--runtime', '--installation-id'),
    'display_name': ('--name', '--display-name'), 'avatar_id': ('--avatar', '--avatar-id'),
    'phase': ('--state', '--phase'), 'overlay': ('--overlay', '--instructions'),
}
FLAGS = {'acknowledge_rules', 'apply', 'probe', 'effective', 'include_archived', 'launch', 'execute'}
INTS = {'expected_revision', 'expected_identity_rev', 'limit', 'after', 'expected_version', 'policy_revision', 'threshold', 'max_instances'}
COMMON_VALUES = {'--project', '--project-id', '--lang', '--host'}
NEW_ROLE_FLAGS = {
    '--project-id', '--role', '--role-id', '--id', '--group', '--type', '--name', '--display-name',
    '--avatar', '--avatar-id', '--role-type', '--runtime', '--runtime-id', '--overlay', '--file',
}


def first_group(argv):
    """Find the command while honoring the legacy flags accepted before it."""
    index = 0
    while index < len(argv):
        token = argv[index]
        if token in COMMON_VALUES:
            index += 2
        elif token.startswith('-') and token.split('=', 1)[0] in COMMON_VALUES | {'--workspace', '--json'}:
            index += 1
        else:
            return token
    return ''


def is_workspace_command(argv):
    group = first_group(argv)
    if group not in ACTIONS and group not in {'dashboard', 'tui'}:
        return False
    if group not in {'role', 'tui'}:
        return True
    flags = {value.split('=', 1)[0] for value in argv if value.startswith('--')}
    if '--legacy' in flags:
        return False
    if group == 'tui' or flags & (NEW_ROLE_FLAGS | {'--workspace'}):
        return True
    if '--host' in flags:
        return False
    common, rest = common_parser().parse_known_args(argv)
    if len(rest) > 1 and rest[1] in {'names', 'avatars', 'prompt', 'join', 'get', 'archive', 'rename'}:
        return True
    if len(rest) > 1 and rest[1] not in {'list', 'create', 'update', '--help', '-h'}:
        return False
    if flags & {'--model', '--effort', '--instructions', '--instructions-file', '--description'}:
        return False
    from .workspace import workspace_selected
    return workspace_selected(getattr(common, 'project', os.getcwd()))


def common_parser():
    opts = CommandParser(add_help=False, allow_abbrev=False, argument_default=argparse.SUPPRESS)
    opts.add_argument('--project', help='project working directory')
    opts.add_argument('--project-id', help='registered project ID')
    opts.add_argument('--json', action='store_true', help='return JSON only')
    opts.add_argument('--workspace', action='store_true', help='use the shared workspace')
    opts.add_argument('--lang', choices=('en', 'zh'))
    opts.add_argument('--host', choices=('codex', 'claude', 'agy'), help=argparse.SUPPRESS)
    return opts


def add_option(parser, group, field):
    names = ALIASES.get(field, ('--' + field.replace('_', '-'),))
    if group == 'role' and field == 'role_id':
        names = (*names, '--id')
    if field in FLAGS:
        parser.add_argument(*names, dest=field, action='store_true')
    elif field == 'acceptance_mode':
        parser.add_argument(*names, choices=('human', 'delivery', 'review'),
                            help='human sign-off, delivery for simple tasks, or independent review')
    elif field == 'target' and group == 'task':
        parser.add_argument(*names, choices=('legacy_import',), help='verify an imported run without an attempt; requires stopped, expected version and reason')
    elif field == 'attention':
        from .task_engine import ATTENTION_FILTERS

        parser.add_argument(*names, choices=ATTENTION_FILTERS, help='filter before pagination')
    elif field == 'archived':
        parser.add_argument('--archived', action=argparse.BooleanOptionalAction)
    elif field in INTS:
        parser.add_argument(*names, dest=field, type=int)
    elif field == 'evidence' and group == 'session':
        parser.add_argument(*names, type=json.loads)
    elif field in {'acceptance', 'evidence', 'files'}:
        parser.add_argument(*names, dest=field, action='append')
    else:
        parser.add_argument(*names, dest=field)


def parse_command(argv):
    common, rest = common_parser().parse_known_args(argv)
    group = rest[0] if rest else ''
    common_help = 'Project selection: --project PATH or --project-id ID. Use --json for machine output.'
    p = CommandParser(prog='crew ' + group, allow_abbrev=False, argument_default=argparse.SUPPRESS,
                      epilog=common_help)
    if group in {'dashboard', 'tui'}:
        if group == 'dashboard':
            p.add_argument('--port', type=int, default=0)
            p.add_argument('--no-browser', action='store_true')
        return group, vars(common) | vars(p.parse_args(rest[1:]))
    if group not in ACTIONS:
        raise InputError('Unknown workspace command: ' + group)
    actions = p.add_subparsers(dest='action', required=True)
    for name, fields in ACTIONS[group].items():
        action = actions.add_parser(name, allow_abbrev=False, argument_default=argparse.SUPPRESS,
                                    epilog=common_help)
        action.add_argument('--file', metavar='JSON_FILE', help='read command fields from a JSON object; use - for stdin')
        action.add_argument('--request-id')
        action.add_argument('--actor-role-id')
        action.add_argument('--binding-id')
        if group == 'role' and name == 'create':
            action.add_argument('role_type_positional', nargs='?')
        if group == 'role' and name == 'update':
            action.add_argument('role_id_positional', nargs='?')
        if group == 'task' and name == 'progress':
            for field in ('progress', 'next', 'blockers', 'decisions'):
                action.add_argument('--' + field, action='append', help='repeat for multiple entries')
        for field in fields.split():
            add_option(action, group, field)
    options = vars(p.parse_args(rest[1:]))
    command = group + '.' + options.pop('action')
    body = {}
    if 'file' in options:
        filename = options.pop('file')
        content = sys.stdin.read() if filename == '-' else Path(filename).expanduser().read_text(encoding='utf-8')
        body = json.loads(content)
        if not isinstance(body, dict):
            raise InputError('Command input must be a JSON object')
    if 'role_type_positional' in options:
        options.setdefault('role_type', options.pop('role_type_positional'))
    if 'role_id_positional' in options:
        options.setdefault('role_id', options.pop('role_id_positional'))
    if command == 'task.progress':
        fields = {k: options.pop(k) for k in ('progress', 'next', 'blockers', 'decisions') if k in options}
        if fields:
            context = body.get('context', {})
            if not isinstance(context, dict):
                raise InputError('Task context must be a JSON object')
            options['context'] = context | fields
    return command, body | vars(common) | options


def write_result(data):
    print(json.dumps(data, ensure_ascii=False, separators=(',', ':')))


def execute(workspace, command, values):
    values = dict(values)
    json_only = values.pop('json', False)
    values.pop('workspace', None)
    values.pop('lang', None)
    values.pop('host', None)
    if command == 'dashboard':
        from .web import serve
        from .workspace_base import WorkspaceError
        project_id = values.get('project_id')
        if not project_id:
            try:
                project_id = workspace.call('project.resolve', {'path': values.get('project') or os.getcwd()})['project_id']
            except WorkspaceError as error:
                if error.code != 'PROJECT_NOT_FOUND' or values.get('project'):
                    raise
        return serve(project_id=project_id, workspace=workspace, port=values.get('port', 0),
                     open_browser=not values.get('no_browser', False))
    if command == 'tui':
        from .workspace_tui import run
        return run(workspace, project_id=values.get('project_id'), path=values.get('project'))
    if command == 'session.open' and not json_only and sys.stdin.isatty() and sys.stdout.isatty():
        values.setdefault('execute', True)
        values.setdefault('terminal', 'current')
    return workspace.call(command, values)


def main(argv):
    from . import core
    from .workspace import Workspace
    from .workspace_base import WorkspaceError
    try:
        command, params = parse_command(argv)
        if command == 'tui' and (not sys.stdin.isatty() or not sys.stdout.isatty()):
            raise InputError('TUI requires a terminal; use crew project list --json')
        result = Workspace.upgrade() if command == 'workspace.upgrade' else execute(Workspace(), command, params)
        if result is not None:
            write_result({'api_version': 1, 'ok': True, **result})
        return 0
    except WorkspaceError as error:
        write_result({'api_version': 1, 'ok': False, 'error': {'code': error.code, 'message': str(error), **({'details': error.details} if getattr(error, 'details', None) is not None else {})}})
        return 2 if error.code in {'INVALID_INPUT', 'INVALID_ARGUMENT'} else 1
    except core.Error as error:
        code = 'DATABASE_BUSY' if 'lock' in str(error).lower() else 'STORAGE_ERROR'
        write_result({'api_version': 1, 'ok': False, 'error': {'code': code, 'message': str(error)}})
        return 1
    except (ValueError, OSError, sqlite3.Error) as error:
        code = 'INVALID_INPUT' if isinstance(error, ValueError) else 'IO_ERROR'
        write_result({'api_version': 1, 'ok': False, 'error': {'code': code, 'message': str(error)}})
        return 2 if code == 'INVALID_INPUT' else 1
    except (KeyboardInterrupt, EOFError):
        write_result({'api_version': 1, 'ok': False, 'error': {'code': 'INTERRUPTED', 'message': 'Interrupted'}})
        return 130
