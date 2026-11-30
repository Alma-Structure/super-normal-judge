#!/usr/bin/env python3
"""Prompt locally without echo; pass keys to Node through an anonymous pipe."""
import getpass
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

if not sys.stdin.isatty():
    sys.exit('Run this command in an interactive terminal; do not pipe credentials.')

node = shutil.which('node')
if not node:
    sys.exit('Node.js 22 or later is required.')

print('Sends one synthetic request to TypeSafe, then one to OpenAI. No retries.')
print('Use the saved production keys. Keys are hidden and are not saved to files.')
try:
    keys = {
        'TYPESAFE_API_KEY': getpass.getpass('TypeSafe production API key: ').strip(),
        'OPENAI_API_KEY': getpass.getpass('OpenAI production API key: ').strip(),
    }
    if not all(keys.values()):
        sys.exit('Both keys are required; no requests sent.')
    # Do not inherit unrelated credentials or local proxy/debug settings.
    environment = {key: value for key, value in os.environ.items()
                   if key in ('PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR')}
    result = subprocess.run(
        [node, str(Path(__file__).with_suffix('.mjs'))],
        input=json.dumps(keys), text=True, env=environment, check=False,
    )
    sys.exit(result.returncode)
except (KeyboardInterrupt, EOFError):
    sys.exit('\nCancelled.')
