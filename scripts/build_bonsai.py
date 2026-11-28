"""Build the pinned, unmodified cbonsai source locally; never install system-wide."""
import json
import os
from pathlib import Path
import shlex
import subprocess

ROOT = Path(__file__).resolve().parents[1]
source = ROOT / 'vendor/cbonsai/cbonsai.c'
binary = ROOT / '.cache/cbonsai/cbonsai'
if not binary.exists() or binary.stat().st_mtime < source.stat().st_mtime:
    binary.parent.mkdir(parents=True, exist_ok=True)
    commit = json.loads((source.parent / 'UPSTREAM.json').read_text())['commit']
    try:
        flags = shlex.split(subprocess.check_output(['pkg-config', '--cflags', '--libs', 'ncursesw', 'panelw'], text=True))
        temporary = binary.with_suffix('.tmp')
        subprocess.run([os.environ.get('CC', 'cc'), '-O2', f'-DCBONSAI_VERSION="{commit[:12]}"', str(source), '-o', str(temporary), *flags], check=True)
        temporary.replace(binary)
    except (FileNotFoundError, subprocess.CalledProcessError) as error:
        raise SystemExit('Building cbonsai requires a C compiler, pkg-config, and ncursesw/panelw development files.') from error
    print('Built cbonsai locally from pinned upstream source.')
