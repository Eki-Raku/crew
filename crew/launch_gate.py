"""Wait in the actual working directory for one committed authorization."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from contextlib import nullcontext

if __package__ in ('', None):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from crew.workdir_identity import collect
from crew.workspace_base import WorkspaceError


def publish(directory, name, data):
    temp = directory / (name + '.tmp')
    temp.write_text(json.dumps(data), encoding='utf-8')
    temp.replace(directory / name)


def main():
    channel = Path(sys.argv[1])
    snapshot = json.loads((channel / 'identity').read_text(encoding='utf-8'))
    cwd = Path.cwd()
    if os.name != 'nt':
        fd = os.open('.', os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fchdir(fd)
        finally:
            os.close(fd)
    pin = nullcontext()
    if os.name == 'nt':
        from crew._windows_hook import contain_children
        from crew._windows_files import directory_handle
        contain_children()
        pin = directory_handle(cwd, False)
    with pin:
        def actual():
            return collect(snapshot['project_id'], snapshot['root']['path'], Path.cwd())
        if actual() != snapshot:
            return 124
        ready = dict(workdir=snapshot, pid=os.getpid()) if os.name == 'nt' else snapshot
        publish(channel, 'ready', ready)
        end = time.monotonic() + 10
        while time.monotonic() < end and channel.is_dir() and not (channel / 'abort').exists():
            if (channel / 'grant').exists():
                try:
                    matches = actual() == snapshot
                except (WorkspaceError, OSError):
                    matches = False
                if not matches:
                    publish(channel, 'changed', True)
                    return 124
                try:
                    if os.name != 'nt':
                        os.execv(sys.argv[2], sys.argv[2:])
                    # Forward the worker's redirected pipes across the Windows launcher.
                    with subprocess.Popen(sys.argv[2:], stdin=sys.stdin, stdout=sys.stdout, stderr=sys.stderr) as child:
                        from crew.process_evidence import windows_child_identity
                        publish(channel, 'host', windows_child_identity(child))
                        code = child.wait()
                        publish(channel, 'exit', code)
                        return code
                except OSError:
                    publish(channel, 'failed', True)
                    return 125
            time.sleep(.01)
    return 124


if __name__ == '__main__':
    sys.exit(main())
