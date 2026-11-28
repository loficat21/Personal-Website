import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSelectionStore, readJson } from './lib/store.mjs';

const curatorRoot = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(curatorRoot);
const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml' };

export function createApp({ root = projectRoot, publicRoot = path.join(root, 'curator/public'), store = createSelectionStore(path.join(root, 'data/selection.json')) } = {}) {
  return http.createServer(async (request, response) => {
    const json = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    try {
      // Prevent websites on other origins (and DNS rebinding) from changing local files.
      const host = request.headers.host || '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return json(403, { error: 'Local access only.' });
      if (request.headers.origin && request.headers.origin !== `http://${host}`) return json(403, { error: 'Cross-origin requests are not allowed.' });
      const url = new URL(request.url, `http://${host}`);
      if (url.pathname.startsWith('/curator/')) url.pathname = url.pathname.slice('/curator'.length);
      if (request.method === 'GET' && url.pathname === '/api/catalog') {
        const catalog = await readJson(path.join(root, 'data/catalog.json'), { version: 1, images: [] });
        const selection = await store.read();
        return json(200, { ...catalog, selection });
      }
      const match = url.pathname.match(/^\/api\/selection\/(\d+)$/);
      if (request.method === 'PUT' && match) {
        let body = '';
        for await (const chunk of request) {
          body += chunk;
          if (body.length > 1024) return json(413, { error: 'Request too large.' });
        }
        let input;
        try { input = JSON.parse(body); } catch { return json(400, { error: 'Invalid JSON.' }); }
        if (typeof input.selected !== 'boolean') return json(400, { error: 'selected must be true or false.' });
        const catalog = await readJson(path.join(root, 'data/catalog.json'), { images: [] });
        if (!catalog.images.some(image => String(image.id) === match[1])) return json(404, { error: 'Unknown image.' });
        return json(200, await store.update(match[1], input.selected));
      }
      if (url.pathname.startsWith('/api/')) return json(404, { error: 'Not found.' });
      if (!['GET', 'HEAD'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
      const asset = url.pathname.startsWith('/assets/');
      const base = asset ? path.join(root, 'assets') : publicRoot;
      const relative = asset ? decodeURIComponent(url.pathname.slice(8)) : decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = path.resolve(base, `.${asset ? '/' : ''}${relative}`);
      const actual = await realpath(file);
      if (!actual.startsWith(`${await realpath(base)}${path.sep}`)) return json(403, { error: 'Not allowed.' });
      const info = await stat(actual);
      if (!info.isFile()) return json(404, { error: 'Not found.' });
      response.writeHead(200, {
        'Content-Type': contentTypes[path.extname(actual)] || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': asset ? 'public, max-age=86400' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
      });
      if (request.method === 'HEAD') return response.end();
      const stream = createReadStream(actual);
      stream.on('error', () => response.destroy());
      stream.pipe(response);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return json(404, { error: 'Not found.' });
      console.error(error.message);
      if (!response.headersSent) json(500, { error: 'Could not read or save project data. Your change was not saved.' });
      else response.destroy();
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const server = createApp();
  server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Port ${port} is busy. Try PORT=3001 npm start.` : error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`Wiki poetics curator: http://127.0.0.1:${port}`));
}
