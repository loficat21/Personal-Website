import http from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createApp as createCurator } from './curator/server.mjs';
import { serveBonsai } from './lib/bonsai.mjs';

const projectRoot = import.meta.dirname;
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8' };

export function createApp({ root = projectRoot } = {}) {
  const curator = createCurator({ root, publicRoot: path.join(root, 'curator/public') });
  return http.createServer(async (request, response) => {
    const fail = (code, text) => { response.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end(text); };
    try {
      const host = request.headers.host || '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return fail(403, 'Local access only.');
      const url = new URL(request.url, `http://${host}`);
      if (url.pathname === '/api/bonsai') return serveBonsai(request, response, url);
      if (url.pathname === '/curator') { response.writeHead(308, { Location: '/curator/' }); return response.end(); }
      if (url.pathname.startsWith('/curator/')) return curator.emit('request', request, response);
      if (!['GET', 'HEAD'].includes(request.method)) return fail(405, 'Method not allowed.');
      const asset = url.pathname.startsWith('/assets/');
      const base = path.join(root, asset ? 'assets' : 'public');
      const relative = decodeURIComponent(asset ? url.pathname.slice(8) : url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
      const requested = path.resolve(base, relative);
      if (!requested.startsWith(base + path.sep)) return fail(403, 'Not allowed.');
      const actual = await realpath(requested);
      if (!actual.startsWith(await realpath(base) + path.sep)) return fail(403, 'Not allowed.');
      const info = await stat(actual);
      if (!info.isFile()) return fail(404, 'Not found.');
      const extension = path.extname(actual);
      const headers = { 'Content-Type': types[extension] || 'application/octet-stream', 'Content-Length': info.size,
        'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': extension === '.json' ? 'no-store' : asset || ['.ttf', '.woff2'].includes(extension) ? 'public, max-age=86400' : 'no-cache' };
      if (extension === '.html') headers['Content-Security-Policy'] = "default-src 'self'; img-src 'self'; font-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'";
      let start = 0, end = info.size - 1, code = 200;
      if (request.headers.range) {
        const match = request.headers.range.match(/^bytes=(\d*)-(\d*)$/);
        if (!match || (!match[1] && !match[2])) { response.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); return response.end(); }
        if (!match[1]) start = Math.max(0, info.size - Number(match[2]));
        else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
        if (start > end || start >= info.size) { response.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); return response.end(); }
        headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
        headers['Content-Length'] = end - start + 1;
        code = 206;
      }
      response.writeHead(code, headers);
      if (request.method === 'HEAD') return response.end();
      const stream = createReadStream(actual, { start, end });
      stream.on('error', () => response.destroy());
      stream.pipe(response);
    } catch (error) {
      if (response.headersSent) return response.destroy();
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return fail(404, 'Not found.');
      if (error instanceof URIError) return fail(400, 'Invalid path.');
      console.error(error.message);
      fail(500, 'Could not load this page.');
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(projectRoot, 'server.mjs')) {
  const port = Number(process.env.PORT || 3000);
  const server = createApp();
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`Personal website: http://127.0.0.1:${port}\nCurator: http://127.0.0.1:${port}/curator/`));
}
