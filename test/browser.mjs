import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createApp } from '../server.mjs';
import { activeBonsaiSessions } from '../lib/bonsai.mjs';

await mkdir('.cache/tests', { recursive: true });
const profile = await mkdtemp(path.resolve('.cache/tests/personal-browser-'));
const server = createApp();
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(process.env.CHROMIUM_BIN || 'chromium', [
  '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-breakpad', '--disable-crash-reporter',
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
  '--disable-sync', '--disable-extensions', '--password-store=basic', '--remote-debugging-address=127.0.0.1',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
  '--remote-debugging-port=0', `--user-data-dir=${path.join(profile, 'chrome')}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, XDG_CONFIG_HOME: path.join(profile, 'config'), XDG_CACHE_HOME: path.join(profile, 'cache') } });
let chromeErrors = '';
chrome.stderr.on('data', chunk => { chromeErrors += chunk.toString(); });
let socket;
const exceptions = [];
const bonsaiRequests = [];
try {
  let port;
  for (let i = 0; i < 100; i++) {
    try { port = (await readFile(path.join(profile, 'chrome/DevToolsActivePort'), 'utf8')).split('\n')[0]; break; } catch { await pause(100); }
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
    if (data.method === 'Network.requestWillBeSent' && new URL(data.params.request.url).pathname === '/api/bonsai') bonsaiRequests.push(data.params.request.url);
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
  const until = async (expression, timeout = 10500) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await evaluate(expression)) return; await pause(70); }
    throw new Error(`Condition not reached: ${expression}`);
  };
  const screenshot = async name => {
    const result = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.resolve('.cache', name), Buffer.from(result.data, 'base64'));
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  const introSeenKey = 'personal-site:intro-image-seen:v1';
  const introId = 'georgescu-roegen-sun';
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: origin });
  await until("document.querySelector('#wikipedia-image')?.dataset.id && document.querySelector('#wikipedia-image').complete");
  await until("document.querySelector('#reroll-image').disabled === false");
  await evaluate('document.fonts.ready');
  const first = await evaluate("document.querySelector('#wikipedia-image').dataset.id");
  const manifest = await (await fetch(`${origin}/images.json`)).json();
  assert.equal(first, introId);
  assert.equal(await evaluate("document.querySelector('#wikipedia-image-link').href"), 'https://en.wikipedia.org/wiki/Nicholas_Georgescu-Roegen');
  assert.equal(await evaluate(`localStorage.getItem('${introSeenKey}')`), '1');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('main > section')].map(section => section.id)"), ['home', 'about', 'hobbies']);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.section-nav a')].map(link => link.hash)"), ['#home', '#about', '#hobbies']);
  assert.ok(await evaluate("[...document.querySelectorAll('a[href^=\"#\"]')].every(link => document.querySelector(link.hash))"));
  assert.equal(await evaluate("document.querySelectorAll('.hobbies-list li').length"), 4);
  assert.ok(await evaluate("document.querySelector('#hobbies').contains(document.querySelector('.bonsai'))"));
  assert.ok(await evaluate("[...document.fonts].some(font => font.family.includes('Libertinus') && font.status === 'loaded')"));
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.section-nav')).display"), 'flex');
  assert.equal(await evaluate("document.querySelector('.section-nav [aria-current]').hash"), '#home');
  assert.ok(await evaluate("(() => { const image = document.querySelector('#wikipedia-image'), b = image.getBoundingClientRect(); return Math.abs(b.x+b.width/2-document.documentElement.clientWidth/2)<1 && b.width<=540 && b.height<=480 && Math.abs(b.width/b.height-image.naturalWidth/image.naturalHeight)<.01; })()"));
  await until("getComputedStyle(document.querySelector('.home .down-arrow')).opacity === '1'");
  await screenshot('personal-home-desktop.png');
  await evaluate("document.querySelector('#reroll-image').click()");
  await until("document.querySelector('#reroll-image').disabled === false");
  const firstRandom = await evaluate("document.querySelector('#wikipedia-image').dataset.id");
  assert.equal(await evaluate("document.querySelector('#wikipedia-image-link').href"), manifest.find(image => image.id === firstRandom).href);
  await send('Page.reload');
  await until("document.querySelector('#wikipedia-image')?.dataset.id && document.querySelector('#wikipedia-image').complete");
  const afterReload = await evaluate("document.querySelector('#wikipedia-image').dataset.id");
  assert.notEqual(afterReload, firstRandom);
  assert.ok(manifest.some(image => image.id === afterReload));
  const wheel = deltaY => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 1000, y: 500, deltaX: 0, deltaY });
  const resetPosition = async expression => { await evaluate(`scrollTo({top:${expression},behavior:'instant'})`); await pause(220); };
  await resetPosition('0');
  await wheel(24);
  await until('scrollY > 0');
  assert.ok(await evaluate('scrollY <= 64'));
  assert.equal(await evaluate("document.querySelector('.section-nav [aria-current]').hash"), '#home');
  await wheel(260);
  // Continued trackpad momentum must not skip the About section.
  for (let i = 0; i < 9; i++) { await pause(80); await wheel(45); }
  await pause(200);
  assert.ok(await evaluate("Math.abs(scrollY - document.querySelector('#about').offsetTop) <= 1"));
  await wheel(80);
  await pause(100);
  assert.ok(await evaluate("scrollY > document.querySelector('#about').offsetTop && scrollY < document.querySelector('#hobbies').offsetTop - innerHeight"));
  await resetPosition("document.querySelector('#hobbies').offsetTop-innerHeight");
  await wheel(260);
  await pause(650);
  assert.ok(await evaluate("Math.abs(scrollY - document.querySelector('#hobbies').offsetTop) <= 1"));
  await pause(220);
  await wheel(-260);
  await pause(650);
  assert.ok(await evaluate("Math.abs(scrollY - (document.querySelector('#hobbies').offsetTop-innerHeight)) <= 1"));
  await resetPosition("document.querySelector('#about').offsetTop");
  await wheel(-260);
  await pause(650);
  assert.equal(await evaluate('scrollY'), 0);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageDown', code: 'PageDown' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageDown', code: 'PageDown' });
  await pause(650);
  assert.ok(await evaluate("Math.abs(scrollY - document.querySelector('#about').offsetTop) <= 1"));
  assert.equal(await evaluate("document.querySelector('.social-link[aria-label*=LinkedIn]').href"), 'https://ch.linkedin.com/in/gian-paredes-08ab32259');
  assert.equal(await evaluate("document.querySelector('.social-link[aria-label*=GitHub]').href"), 'https://github.com/loficat21');
  assert.equal(await evaluate("document.querySelector('a[href=\"https://swissloop.ch/\"]').textContent"), 'Swissloop');
  assert.equal(await evaluate("document.querySelector('.bonsai-credit a').href"), 'https://gitlab.com/jallbrit/cbonsai');
  // Start a fresh page after the scrolling checks to observe a single tree's lifecycle.
  await send('Page.navigate', { url: origin });
  await until("document.querySelector('#reroll-image')?.disabled === false");
  assert.equal(await evaluate("document.querySelector('.bonsai').dataset.state"), undefined);
  const requestCountBeforeTree = bonsaiRequests.length;
  for (const id of ['about', 'hobbies']) {
    await evaluate(`document.querySelector('#${id}').scrollIntoView({behavior:'instant'})`);
    await until(`document.querySelector('.section-nav [aria-current]').hash === '#${id}'`);
    assert.equal(await evaluate("document.querySelectorAll('.section-nav [aria-current]').length"), 1);
    if (id === 'about') await screenshot('personal-about-desktop.png');
    if (id === 'hobbies') {
      await evaluate("document.querySelector('.bonsai').scrollIntoView({behavior:'instant',block:'center'})");
      await until("document.querySelector('.bonsai').classList.contains('bonsai-live')");
      const initialTree = await evaluate("document.querySelector('.bonsai').textContent");
      await pause(400);
      assert.notEqual(await evaluate("document.querySelector('.bonsai').textContent"), initialTree);
      assert.equal(await evaluate("document.querySelector('.bonsai').dataset.state"), 'growing');
      await screenshot('personal-hobbies-desktop.png');
    }
  }
  await evaluate("document.querySelector('#about').scrollIntoView({behavior:'instant'})");
  await until("document.querySelector('.bonsai').getBoundingClientRect().top > innerHeight");
  assert.equal(activeBonsaiSessions(), 1);
  const offscreenTree = await evaluate("document.querySelector('.bonsai').textContent");
  await pause(400);
  assert.notEqual(await evaluate("document.querySelector('.bonsai').textContent"), offscreenTree);
  // The actual live native process finishes while the tree is offscreen.
  await until("document.querySelector('.bonsai').dataset.state === 'complete'", 90000);
  const finishedTree = await evaluate("document.querySelector('.bonsai').textContent");
  for (let i = 0; i < 100 && activeBonsaiSessions(); i++) await pause(20);
  assert.equal(activeBonsaiSessions(), 0);
  assert.equal(bonsaiRequests.length, requestCountBeforeTree + 1);
  await evaluate("document.querySelector('.bonsai').scrollIntoView({behavior:'instant',block:'center'})");
  await pause(250);
  assert.equal(await evaluate("document.querySelector('.bonsai').textContent"), finishedTree);
  assert.equal(bonsaiRequests.length, requestCountBeforeTree + 1);
  await evaluate("document.querySelector('#hobbies').scrollIntoView({behavior:'instant'})");
  assert.equal(await evaluate("document.querySelectorAll('.polyring a').length"), 3);
  assert.ok(await evaluate("document.querySelector('a[href$=\"collapse-of-civilizations.pdf\"]').target === '_blank'"));
  await screenshot('personal-footer-desktop.png');
  await resetPosition("document.querySelector('#hobbies').offsetTop");
  await wheel(1500);
  await pause(100);
  assert.ok(await evaluate('Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) <= 1'));
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await evaluate("document.querySelector('#home').scrollIntoView({behavior:'instant'})");
  await pause(200);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.section-nav')).display"), 'none');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await screenshot('personal-home-mobile.png');
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 600 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: 570 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: 300 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await pause(650);
  assert.ok(await evaluate("Math.abs(scrollY - document.querySelector('#about').offsetTop) <= 1"));
  await evaluate("document.querySelector('.bonsai').scrollIntoView({behavior:'instant',block:'center'})");
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await screenshot('personal-hobbies-mobile.png');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.down-arrow')).animationName"), 'none');
  await until("document.querySelector('.bonsai').dataset.state === 'complete'");
  assert.equal(await evaluate("document.querySelector('.bonsai').textContent"), finishedTree);
  assert.equal(bonsaiRequests.length, requestCountBeforeTree + 1);
  assert.ok(await evaluate("document.querySelector('.bonsai').textContent.includes('&')"));
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await screenshot('personal-bonsai-finished-mobile.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await screenshot('personal-bonsai-finished-desktop.png');

  // A tall viewport centers both full content groups with equal space above and below.
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1800, deviceScaleFactor: 1, mobile: false });
  await pause(150);
  for (const id of ['about', 'hobbies']) {
    await evaluate(`document.querySelector('#${id}').scrollIntoView({behavior:'instant'})`);
    const spacing = await evaluate(`(() => { const section=document.querySelector('#${id}').getBoundingClientRect(), content=document.querySelector('.${id}-content').getBoundingClientRect(); return { above:content.top-section.top, below:section.bottom-content.bottom, height:section.height }; })()`);
    assert.equal(spacing.height, 1800);
    assert.ok(Math.abs(spacing.above-spacing.below) < 1);
    await screenshot(`personal-${id}-centered-desktop.png`);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  await evaluate("document.querySelector('#home').scrollIntoView({behavior:'instant'})");
  await send('Page.reload');
  await until("document.querySelector('#reroll-image')?.disabled === false");
  assert.equal(await evaluate("document.querySelector('.bonsai').dataset.state"), undefined);
  await evaluate("document.querySelector('.bonsai').scrollIntoView({behavior:'instant',block:'center'})");
  await until("document.querySelector('.bonsai').dataset.state === 'complete'");
  assert.equal(bonsaiRequests.length, requestCountBeforeTree + 2);
  assert.equal(new URL(bonsaiRequests.at(-1)).searchParams.get('mode'), 'still');
  assert.notEqual(new URL(bonsaiRequests.at(-1)).searchParams.get('seed'), new URL(bonsaiRequests.at(-2)).searchParams.get('seed'));

  // Two real local screenshots make portrait sizing and the transition order deterministic.
  await send('Emulation.setEmulatedMedia', { features: [] });
  const portrait = manifest.find(image => image.height / image.width > 1.8);
  const landscape = manifest.find(image => image.width / image.height > 1.8);
  const fixtureSource = images => `{
    const nativeFetch = window.fetch;
    const images = ${JSON.stringify(images)};
    window.fetch = (url, ...args) => url === '/images.json' ? Promise.resolve(new Response(JSON.stringify(images))) : nativeFetch(url, ...args);
    Math.random = () => .999;
    sessionStorage.removeItem('last-wikipedia-image');
    localStorage.setItem('${introSeenKey}', '1');
  }`;
  let fixture = await send('Page.addScriptToEvaluateOnNewDocument', { source: fixtureSource([portrait, landscape]) });
  await send('Page.navigate', { url: origin });
  await until(`document.querySelector('#wikipedia-image')?.dataset.id === '${portrait.id}'`);
  assert.ok(await evaluate("document.querySelector('#wikipedia-image').getAnimations().some(animation => animation.effect.getKeyframes().at(-1).opacity === '1')"));
  await until("document.querySelector('#reroll-image').disabled === false");
  assert.ok(await evaluate("document.querySelector('#wikipedia-image').getBoundingClientRect().height > 400"));
  await screenshot('personal-portrait-desktop.png');
  const timing = await evaluate(`(() => {
    document.querySelector('#reroll-image').click();
    return ['#wikipedia-image', '.die'].map(selector => document.querySelector(selector).getAnimations()[0].effect.getTiming().duration);
  })()`);
  assert.deepEqual(timing, [320, 320]);
  await pause(120);
  assert.equal(await evaluate("document.querySelector('#wikipedia-image').dataset.id"), portrait.id);
  assert.ok(await evaluate("Number(getComputedStyle(document.querySelector('#wikipedia-image')).opacity) > 0 && Number(getComputedStyle(document.querySelector('#wikipedia-image')).opacity) < 1"));
  await until(`document.querySelector('#wikipedia-image').dataset.id === '${landscape.id}'`);
  assert.equal(await evaluate("document.querySelector('.die').getAnimations().length"), 0);
  assert.ok(await evaluate("document.querySelector('#wikipedia-image').getAnimations().some(animation => animation.effect.getKeyframes().at(-1).opacity === '1')"));
  assert.equal(await evaluate("document.querySelector('#wikipedia-image-link').href"), landscape.href);
  await until("document.querySelector('#reroll-image').disabled === false");
  assert.ok(await evaluate("document.querySelector('#wikipedia-image').getBoundingClientRect().width > 500"));
  await screenshot('personal-landscape-desktop.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await evaluate("document.querySelector('#reroll-image').focus()");
  assert.equal(await evaluate('document.activeElement.id'), 'reroll-image');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await until(`document.querySelector('#wikipedia-image').dataset.id === '${portrait.id}' && !document.querySelector('#reroll-image').disabled`);
  assert.equal(await evaluate("document.querySelector('#wikipedia-image').getAnimations().length + document.querySelector('.die').getAnimations().length"), 0);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await screenshot('personal-portrait-mobile.png');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: fixture.identifier });

  // A later visit stays random even when session storage has been cleared.
  await evaluate("sessionStorage.clear()");
  await send('Page.navigate', { url: origin });
  await until("document.querySelector('#reroll-image')?.disabled === false");
  const laterVisit = await evaluate("document.querySelector('#wikipedia-image').dataset.id");
  assert.ok(manifest.some(image => image.id === laterVisit));

  // A failed default load falls back to the curated pool without consuming the introduction.
  await evaluate(`localStorage.removeItem('${introSeenKey}')`);
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Network.setBlockedURLs', { urls: ['*georgescu-roegen-sun.png*'] });
  await send('Page.navigate', { url: origin });
  await until("document.querySelector('#reroll-image')?.disabled === false");
  const failedIntroFallback = await evaluate("document.querySelector('#wikipedia-image').dataset.id");
  assert.ok(manifest.some(image => image.id === failedIntroFallback));
  assert.equal(await evaluate(`localStorage.getItem('${introSeenKey}')`), null);
  await send('Network.setBlockedURLs', { urls: [] });
  await send('Page.reload');
  await until("document.querySelector('#reroll-image')?.disabled === false");
  assert.equal(await evaluate("document.querySelector('#wikipedia-image').dataset.id"), introId);
  assert.equal(await evaluate(`localStorage.getItem('${introSeenKey}')`), '1');
  await send('Network.setCacheDisabled', { cacheDisabled: false });

  // Disabled persistent storage must not prevent the default image or random rerolls.
  const blockedStorage = await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Storage disabled','SecurityError')}})" });
  await send('Page.navigate', { url: origin });
  await until("document.querySelector('#reroll-image')?.disabled === false");
  assert.equal(await evaluate("document.querySelector('#wikipedia-image').dataset.id"), introId);
  await evaluate("document.querySelector('#reroll-image').click()");
  await until("document.querySelector('#reroll-image').disabled === false");
  const withoutStorage = await evaluate("document.querySelector('#wikipedia-image').dataset.id");
  assert.ok(manifest.some(image => image.id === withoutStorage));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: blockedStorage.identifier });
  fixture = await send('Page.addScriptToEvaluateOnNewDocument', { source: fixtureSource([portrait, { ...landscape, src: '/missing-image.png' }]) });
  await send('Page.navigate', { url: origin });
  await until("document.querySelector('#reroll-image')?.disabled === false");
  await evaluate("document.querySelector('#reroll-image').click()");
  await until("document.querySelector('#image-status').className === 'image-error' && !document.querySelector('#reroll-image').disabled");
  assert.equal(await evaluate("document.querySelector('#wikipedia-image').dataset.id"), portrait.id);
  assert.equal(await evaluate("document.querySelector('#wikipedia-image-link').href"), portrait.href);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#wikipedia-image')).opacity"), '1');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: fixture.identifier });
  await send('Page.navigate', { url: `${origin}/curator/` });
  await until("document.querySelector('#gallery')?.children.length > 0");
  assert.equal(await evaluate("document.querySelector('#selected-count').textContent"), '561');
  assert.deepEqual(exceptions, []);
  console.log('Personal-site browser checks passed: first-visit default, later random visits/rerolls, failed default and blocked storage recovery, three-section navigation, centered readable hobbies and About, persistent bonsai growth, and all image, responsive layout, footer, and curator route checks.');
} finally {
  socket?.close(); chrome.kill('SIGTERM');
  await new Promise(resolve => { if (chrome.exitCode !== null) resolve(); else chrome.once('exit', resolve); });
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
