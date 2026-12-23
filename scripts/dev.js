#!/usr/bin/env bun
/**
 * Tiny static file server for local development (`bun run dev`).
 *
 * It serves the repository root as-is — there is NO backend logic here. The
 * conversion runs in the browser; this file only exists so `http://localhost`
 * has the right MIME types (notably `.js` → text/javascript, needed for ES
 * modules and workers). Any static host works just as well: GitHub Pages,
 * `python3 -m http.server`, `npx serve`, etc.
 */
import { extname, join, normalize, resolve, sep } from 'node:path';
import { stat } from 'node:fs/promises';

const root = resolve(import.meta.dir, '..');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 5173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const text = (body, status, extra = {}) =>
  new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });

const server = Bun.serve({
  hostname: host,
  port,
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return text('Method Not Allowed', 405, { Allow: 'GET, HEAD' });
    }

    const url = new URL(request.url);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return text('Bad Request', 400);
    }

    // Resolve inside the project root only. Never serve dotfiles or the
    // dependency directory, even if they exist locally.
    let relative = normalize(pathname).replace(/^([/\\])+/, '');
    if (relative.split(/[/\\]/).some((part) => part === '..')) return text('Forbidden', 403);
    if (relative.split(/[/\\]/).some((part) => part.startsWith('.') || part === 'node_modules')) {
      return text('Not Found', 404);
    }

    let target = resolve(root, relative);
    if (target !== root && !target.startsWith(root + sep)) return text('Forbidden', 403);

    let info;
    try {
      info = await stat(target);
      if (info.isDirectory()) {
        target = join(target, 'index.html');
        info = await stat(target);
      }
    } catch {
      return text('Not Found', 404);
    }
    if (!info.isFile()) return text('Not Found', 404);

    const type = MIME[extname(target).toLowerCase()] || 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Content-Length': String(info.size),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response(Bun.file(target), { status: 200, headers });
  },
});

console.log(`xgif dev server (static files only, no backend)`);
console.log(`  http://${host}:${port}/`);
console.log('Press Ctrl+C to stop.');
