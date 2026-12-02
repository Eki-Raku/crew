"""Create a disposable CLI that advertises help and executes the supplied native turn."""
from pathlib import Path
import sys
import textwrap


def write_host(path, *, help_text='SESSION_ID --json --model --config',
               version='fixture 1.2.3', body='raise SystemExit(33)'):
    path = Path(path).with_suffix('.py')
    source = (f'#!{sys.executable}\n'
              'import json, os, sys, time\n'
              'from pathlib import Path\n'
              'if "--version" in sys.argv[1:]:\n'
              f'    print({version!r})\n'
              'elif "--help" in sys.argv[1:]:\n'
              f'    print({help_text!r})\n'
              'else:\n' + textwrap.indent(textwrap.dedent(body).strip(), '    ') + '\n')
    path.write_text(source, encoding='utf-8', newline='\n')
    path.chmod(0o700)
    return path
