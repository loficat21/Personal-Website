import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { createApp } from '../server.mjs';
import { activeBonsaiSessions } from '../lib/bonsai.mjs';

async function fixture(t) {
  const server = createApp();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}/api/bonsai`;
}

test('native cbonsai produces a finished tree without growth frames for reduced motion', async t => {
  const url = await fixture(t);
  const response = await fetch(`${url}?mode=still&seed=1`, { signal: AbortSignal.timeout(10000) });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const body = await response.text();
  assert.doesNotMatch(body, /event: frame/);
  assert.match(body, /event: done/);
  const { text } = JSON.parse(body.split('\ndata: ')[1].trim());
  assert.ok(text.includes('&') && text.includes('(_________)'));
  assert.equal(text.split('\n').length, 28);
  assert.ok(text.split('\n').every(line => line.length <= 64));
  assert.ok(!text.includes('\x1b'));
  assert.equal(activeBonsaiSessions(), 0);
});

test('live mode streams changing native growth and cleans up after disconnect', async t => {
  const url = await fixture(t);
  const controller = new AbortController();
  const response = await fetch(`${url}?mode=live&seed=1`, { signal: controller.signal });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames = [];
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    while (frames.length < 3) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        if (event.startsWith('event: frame')) frames.push(JSON.parse(event.split('\ndata: ')[1]).text);
      }
    }
    assert.ok(new Set(frames).size >= 3);
    assert.equal(activeBonsaiSessions(), 1);
  } finally { clearTimeout(timeout); controller.abort(); }
  for (let i = 0; i < 100 && activeBonsaiSessions(); i++) await pause(20);
  assert.equal(activeBonsaiSessions(), 0);
});

test('stream rejects invalid options and cross-origin access before launching processes', async t => {
  const url = await fixture(t);
  assert.equal((await fetch(`${url}?mode=unknown`)).status, 400);
  assert.equal((await fetch(`${url}?seed=0`)).status, 400);
  assert.equal((await fetch(url, { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal(activeBonsaiSessions(), 0);
});
