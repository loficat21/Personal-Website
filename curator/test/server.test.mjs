import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server.mjs';
import { atomicJson, createSelectionStore } from '../lib/store.mjs';

const cache = path.resolve('.cache/tests');
async function fixture(t) {
  await mkdir(cache, { recursive: true });
  const root = await mkdtemp(path.join(cache, 'server-'));
  await mkdir(path.join(root, 'data'));
  await mkdir(path.join(root, 'public'));
  await mkdir(path.join(root, 'assets'));
  await writeFile(path.join(root, 'data/catalog.json'), JSON.stringify({ images: [{ id: '123' }, { id: '456' }] }));
  await writeFile(path.join(root, 'public/index.html'), '<h1>Curator</h1>');
  const server = createApp({ root, publicRoot: path.join(root, 'public') });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  return { root, server, url: `http://127.0.0.1:${server.address().port}` };
}

test('removal, concurrent updates, restoration and server restart preserve choices', async t => {
  const { root, server, url } = await fixture(t);
  const update = (id, selected) => fetch(`${url}/api/selection/${id}`, { method: 'PUT', body: JSON.stringify({ selected }) });
  assert.equal((await fetch(url)).status, 200);
  const responses = await Promise.all([update('123', false), update('456', false)]);
  assert.ok(responses.every(response => response.ok));
  assert.deepEqual(new Set(JSON.parse(await readFile(path.join(root, 'data/selection.json'))).removed), new Set(['123', '456']));
  await update('123', true);
  await new Promise(resolve => server.close(resolve));
  const restarted = createApp({ root, publicRoot: path.join(root, 'public') });
  await new Promise((resolve, reject) => { restarted.once('error', reject); restarted.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => restarted.close(resolve)));
  const result = await (await fetch(`http://127.0.0.1:${restarted.address().port}/api/catalog`)).json();
  assert.deepEqual(result.selection.removed, ['456']);
});

test('invalid IDs, malformed updates, cross-origin access, and private files are rejected', async t => {
  const { url } = await fixture(t);
  for (const [id, body, status] of [['999', '{"selected":false}', 404], ['123', '{"selected":"false"}', 400], ['123', 'oops', 400]]) {
    const response = await fetch(`${url}/api/selection/${id}`, { method: 'PUT', body });
    assert.equal(response.status, status);
  }
  assert.equal((await fetch(`${url}/data/selection.json`)).status, 404);
  assert.equal((await fetch(`${url}/api/catalog`, { headers: { Origin: 'https://elsewhere.example' } })).status, 403);
  const hostStatus = await new Promise((resolve, reject) => {
    http.get(`${url}/api/catalog`, { headers: { Host: 'elsewhere.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
  });
  assert.equal(hostStatus, 403);
  assert.notEqual((await fetch(`${url}/%2e%2e%2fdata/catalog.json`)).status, 200);
});

test('failed writes preserve confirmed state and do not poison the write queue', async t => {
  const { root } = await fixture(t);
  const file = path.join(root, 'data/selection.json');
  await atomicJson(file, { version: 1, removed: ['123'] });
  let fail = true;
  const store = createSelectionStore(file, async (...args) => { if (fail) throw new Error('Disk unavailable'); return atomicJson(...args); });
  await assert.rejects(store.update('456', false), /Disk unavailable/);
  assert.deepEqual((await store.read()).removed, ['123']);
  fail = false;
  await store.update('456', false);
  assert.deepEqual((await store.read()).removed, ['123', '456']);
});
