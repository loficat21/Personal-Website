import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import path from 'node:path';
import xterm from '@xterm/headless';

const { Terminal } = xterm;
const root = path.resolve(import.meta.dirname, '..');
let active = 0;
export const activeBonsaiSessions = () => active;

export async function serveBonsai(request, response, url) {
  const reject = (code, message) => { response.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end(message); };
  if (request.method !== 'GET') return reject(405, 'Method not allowed.');
  if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) return reject(403, 'Same-origin access only.');
  if (request.headers['sec-fetch-site'] === 'cross-site') return reject(403, 'Same-origin access only.');
  const mode = url.searchParams.get('mode') || 'live';
  const seed = url.searchParams.get('seed') || String(randomInt(1, 2147483647));
  if (!['live', 'still'].includes(mode) || !/^\d+$/.test(seed) || Number(seed) < 1 || Number(seed) > 2147483647) return reject(400, 'Invalid bonsai configuration.');
  if (active >= 8) return reject(503, 'The bonsai is busy. Please try again shortly.');
  try { await access(path.join(root, '.cache/cbonsai/cbonsai')); }
  catch { return reject(503, 'Run npm run build:bonsai first.'); }

  const terminal = new Terminal({ cols: 64, rows: 28, scrollback: 0, allowProposedApi: true });
  const process = spawn('python3', [path.join(root, 'scripts/bonsai_pty.py'), mode, seed], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  active++;
  let disconnected = false, exitedScreen = false, previous = '', disposed = false;
  let diagnostic = '';
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  response.flushHeaders();
  const send = (event, data) => { if (!disconnected) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const frame = () => {
    if (disconnected || exitedScreen || terminal.buffer.active.type !== 'alternate') return;
    const text = Array.from({ length: 28 }, (_, row) => terminal.buffer.active.getLine(row)?.translateToString(true) || '').join('\n');
    if (text.trim() && text !== previous) { previous = text; if (mode === 'live') send('frame', { text, cols: 64, rows: 28 }); }
  };
  // Capture the final tree before ncurses leaves its alternate screen for --print output.
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, parameters => {
    if (parameters.includes(1049)) { frame(); exitedScreen = true; }
    return false;
  });
  process.stdout.on('data', data => terminal.write(data, frame));
  process.stderr.on('data', data => { diagnostic = (diagnostic + data.toString()).slice(-2000); });
  const timer = setTimeout(() => process.kill('SIGTERM'), 90000);
  timer.unref();
  const dispose = () => {
    if (disposed) return;
    disposed = true; active--; clearTimeout(timer); terminal.dispose();
  };
  process.on('error', error => {
    send('fault', { message: 'The bonsai could not start.' });
    if (!disconnected) response.end();
    console.error('cbonsai:', error.message);
    dispose();
  });
  process.on('close', code => {
    if (disposed) return;
    terminal.write('', () => {
      frame();
      if (previous && code === 0) send('done', { text: previous });
      else {
        send('fault', { message: 'The bonsai could not finish.' });
        if (diagnostic) console.error('cbonsai:', diagnostic);
      }
      if (!disconnected) response.end();
      dispose();
    });
  });
  response.on('close', () => { disconnected = true; process.kill('SIGTERM'); });
}
