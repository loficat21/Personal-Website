import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, symlink, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server.mjs';

async function fixture(t) {
  await mkdir('.cache/tests', { recursive: true });
  const root = await mkdtemp(path.resolve('.cache/tests/personal-'));
  for (const name of ['public', 'assets', 'curator']) await symlink(path.resolve(name), path.join(root, name));
  await mkdir(path.join(root, 'data'));
  await writeFile(path.join(root, 'data/catalog.json'), JSON.stringify({ images: [{ id: '123' }] }));
  const server = createApp({ root });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('personal homepage and manifest are separate from the preserved curator', async t => {
  const origin = await fixture(t);
  const home = await (await fetch(origin)).text();
  assert.match(home, /Gian Paredes/);
  assert.match(home, /id="hobbies"/);
  assert.doesNotMatch(home, /id="gallery"/);
  const response = await fetch(`${origin}/images.json`);
  assert.match(response.headers.get('content-type'), /application\/json/);
  const images = await response.json();
  assert.equal(images.length, 561);
  assert.ok(images.every(image => image.href && image.src && image.preview));
  assert.equal((await fetch(`${origin}/api/catalog`)).status, 404);
  assert.equal((await fetch(`${origin}/curator`, { redirect: 'manual' })).status, 308);
  const curator = await (await fetch(`${origin}/curator/`)).text();
  assert.match(curator, /id="gallery"/);
  assert.match(curator, /\/curator\/app.js/);
  assert.equal((await fetch(`${origin}/curator/app.js`)).status, 200);
  const save = await fetch(`${origin}/curator/api/selection/123`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"selected":false}' });
  assert.equal(save.status, 200);
  assert.deepEqual((await (await fetch(`${origin}/curator/api/catalog`)).json()).selection.removed, ['123']);
});

test('PDF and local font have correct types; byte ranges support the PDF viewer', async t => {
  const origin = await fixture(t);
  const pdf = await fetch(`${origin}/documents/collapse-of-civilizations.pdf`, { headers: { Range: 'bytes=0-4' } });
  assert.equal(pdf.status, 206);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-range'), /^bytes 0-4\//);
  assert.equal(await pdf.text(), '%PDF-');
  const invalid = await fetch(`${origin}/documents/collapse-of-civilizations.pdf`, { headers: { Range: 'bytes=999999999-' } });
  assert.equal(invalid.status, 416);
  const font = await fetch(`${origin}/fonts/libertinus-serif-regular.ttf`, { method: 'HEAD' });
  assert.equal(font.headers.get('content-type'), 'font/ttf');
  assert.equal(font.status, 200);
  assert.notEqual((await fetch(`${origin}/%2e%2e%2fdata/catalog.json`)).status, 200);
});
