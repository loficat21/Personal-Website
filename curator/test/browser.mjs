// Dependency-free Chromium checks, using its DevTools protocol and an isolated copy of curation data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, copyFile, symlink, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createApp } from '../server.mjs';
import { createSelectionStore, atomicJson } from '../lib/store.mjs';

const project = path.resolve(import.meta.dirname, '../..');
await mkdir(path.join(project, '.cache/tests'), { recursive: true });
const root = await mkdtemp(path.join(project, '.cache/tests/browser-'));
await mkdir(path.join(root, 'data'));
await symlink(path.join(project, 'curator/public'), path.join(root, 'public'));
await symlink(path.join(project, 'assets'), path.join(root, 'assets'));
await copyFile(path.join(project, 'data/catalog.json'), path.join(root, 'data/catalog.json'));
const fixtureCatalog = JSON.parse(await readFile(path.join(root, 'data/catalog.json'), 'utf8'));
fixtureCatalog.images = fixtureCatalog.images.slice(0, 200);
delete fixtureCatalog.currentBatch;
await atomicJson(path.join(root, 'data/catalog.json'), fixtureCatalog);
let failWrites = false;
const store = createSelectionStore(path.join(root, 'data/selection.json'), (...args) => {
  if (failWrites) throw new Error('Simulated disk failure');
  return atomicJson(...args);
});
const server = createApp({ root, publicRoot: path.join(root, 'public'), store });
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(process.env.CHROMIUM_BIN || 'chromium', [
  '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-breakpad', '--disable-crash-reporter',
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
  '--disable-sync', '--disable-extensions', '--password-store=basic', '--remote-debugging-address=127.0.0.1',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
  '--remote-debugging-port=0', `--user-data-dir=${path.join(root, 'chrome')}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, XDG_CONFIG_HOME: path.join(root, 'config'), XDG_CACHE_HOME: path.join(root, 'cache') } });
let chromeErrors = '';
chrome.stderr.on('data', chunk => { chromeErrors += chunk.toString(); });
let socket;
const exceptions = [];
try {
  let port;
  for (let i = 0; i < 100; i++) {
    try { port = (await readFile(path.join(root, 'chrome/DevToolsActivePort'), 'utf8')).split('\n')[0]; break; } catch { await pause(100); }
    if (chrome.exitCode !== null) throw new Error(chromeErrors);
  }
  if (!port) throw new Error(`Chromium did not launch: ${chromeErrors}`);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const data = JSON.parse(event.data);
    if (data.method === 'Runtime.exceptionThrown') exceptions.push(data.params.exceptionDetails);
    if (pending.has(data.id)) {
      const { resolve, reject, timer } = pending.get(data.id); clearTimeout(timer); pending.delete(data.id);
      if (data.error) reject(new Error(data.error.message)); else resolve(data.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 15000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await pause(70); }
    throw new Error(`Condition not reached: ${expression}`);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: origin });
  await until("document.querySelectorAll('.tile').length === 200 && document.querySelector('#save-state').textContent === 'Saved to project'");
  await until("[...document.querySelectorAll('.tile img')].slice(0, 20).every(img => img.complete && img.naturalWidth)");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#gallery')).gridTemplateColumns.split(' ').length"), 10);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.tile-action')).opacity"), '0');
  const bounds = await evaluate("JSON.stringify((() => {const b=document.querySelector('.tile').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+10}})())");
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...JSON.parse(bounds) });
  await until("getComputedStyle(document.querySelector('.tile-action')).opacity === '1'");
  const desktop = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(project, '.cache/preview-desktop.png'), Buffer.from(desktop.data, 'base64'));
  await evaluate("document.querySelector('.tile-action').click()");
  await until("document.querySelector('#selected-count').textContent === '199' && document.querySelector('#save-state').textContent === 'Saved to project'");
  assert.equal((await store.read()).removed.length, 1);
  await send('Page.reload');
  await until("document.querySelector('#selected-count').textContent === '199'");
  await evaluate("document.querySelector('#removed-tab').click()");
  assert.equal(await evaluate("document.querySelectorAll('.tile').length"), 1);
  await evaluate("document.querySelector('.tile-action').focus()");
  await until("getComputedStyle(document.querySelector('.tile-action')).opacity === '1'");
  await evaluate("document.querySelector('.tile-action').click()");
  await until("document.querySelector('#removed-count').textContent === '0' && document.querySelector('#save-state').textContent === 'Saved to project'");
  await evaluate("document.querySelector('#undo').click()");
  await until("document.querySelector('#removed-count').textContent === '1' && document.querySelector('#save-state').textContent === 'Saved to project'");
  await evaluate("document.querySelector('.tile-action').click()");
  await until("document.querySelector('#removed-count').textContent === '0' && document.querySelector('#save-state').textContent === 'Saved to project'");
  await evaluate("document.querySelector('#selected-tab').click(); document.querySelector('.image-button').click()");
  await until("document.querySelector('dialog').open && document.querySelector('#detail-image').complete && document.querySelector('#detail-image').naturalWidth > 0");
  assert.ok(await evaluate("document.querySelector('#detail-links a').href.startsWith('https://')"));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until("!document.querySelector('dialog').open");
  failWrites = true;
  await evaluate("document.querySelector('.tile-action').click()");
  await until("document.querySelector('#save-state').textContent === 'Change not saved'");
  assert.equal(await evaluate("document.querySelectorAll('.tile').length"), 200);
  assert.equal((await store.read()).removed.length, 0);
  assert.equal(await evaluate("document.querySelector('#error').hidden"), false);
  failWrites = false;
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await evaluate("document.querySelector('#error').hidden = true; document.querySelector('#save-state').textContent = 'Saved to project'; document.activeElement.blur(); window.scrollTo(0,0)");
  await until("getComputedStyle(document.querySelector('#gallery')).gridTemplateColumns.split(' ').length === 3");
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await until("getComputedStyle(document.querySelector('.tile-action')).opacity === '1'");
  const mobile = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(project, '.cache/preview-mobile.png'), Buffer.from(mobile.data, 'base64'));
  fixtureCatalog.currentBatch = 'test-round';
  fixtureCatalog.images.forEach((image, index) => { image.batchId = index < 120 ? 'test-round' : 'older'; });
  await atomicJson(path.join(root, 'data/catalog.json'), fixtureCatalog);
  await send('Page.reload');
  await until("document.querySelector('#new-tab').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('.tile').length === 120");
  assert.equal(await evaluate("document.querySelector('#selected-count').textContent"), '200');
  await evaluate("document.querySelector('.tile-action').click()");
  await until("document.querySelector('#new-count').textContent === '119' && document.querySelector('#save-state').textContent === 'Saved to project'");
  await evaluate("document.querySelector('#removed-tab').click();document.querySelector('.tile-action').click()");
  await until("document.querySelector('#new-count').textContent === '120' && document.querySelector('#save-state').textContent === 'Saved to project'");
  await evaluate("document.querySelector('#selected-tab').click()");
  assert.equal(await evaluate("document.querySelectorAll('.tile').length"), 200);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  assert.deepEqual(exceptions, []);
  console.log('Browser checks passed: desktop grid, hover, keyboard focus, touch, persistence, restore, Undo, enlarged view, Escape, failed-save recovery, and responsive layout.');
} finally {
  socket?.close();
  chrome.kill('SIGTERM');
  await new Promise(resolve => { if (chrome.exitCode !== null) resolve(); else chrome.once('exit', resolve); });
  await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
