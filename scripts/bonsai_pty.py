"""Give cbonsai a real PTY and forward its live terminal output to the Node server."""
import errno
import fcntl
import os
from pathlib import Path
import pty
import select
import signal
import struct
import subprocess
import sys
import termios

ROOT = Path(__file__).resolve().parents[1]
mode, seed = sys.argv[1:3]
if mode not in ('live', 'still') or not seed.isdigit() or not 1 <= int(seed) <= 2147483647:
    sys.exit('Invalid bonsai configuration')

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 28, 64, 0, 0))
args = [str(ROOT / '.cache/cbonsai/cbonsai'), '-p', '-b', '2', '-s', seed]
if mode == 'live':
    args += ['--live', '--time', '0.02']
environment = {**os.environ, 'TERM': 'xterm-256color', 'LC_ALL': 'C.UTF-8', 'XDG_CACHE_HOME': str(ROOT / '.cache/cbonsai')}
process = subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave, cwd=ROOT, env=environment, start_new_session=True)
os.close(slave)
running = True


def stop(*_):
    global running
    running = False


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
try:
    while running:
        readable, _, _ = select.select([master], [], [], .25)
        if not readable:
            if process.poll() is not None:
                break
            continue
        try:
            chunk = os.read(master, 65536)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not chunk:
            break
        os.write(sys.stdout.fileno(), chunk)
except BrokenPipeError:
    pass
finally:
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
    code = process.wait()
    os.close(master)
sys.exit(code if code >= 0 else 0)
