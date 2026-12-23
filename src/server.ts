import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { XgifError, errorMessage, isXgifError } from './errors.ts';
import { DEFAULTS, downloadGifs, inspectPost } from './xgif.ts';

export interface ServerOptions {
  port?: number;
  hostname?: string;
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>xgif — X post → optimized GIF</title>
<style>
:root { color-scheme: dark; --bg:#0b0f17; --card:#131a26; --line:#243044; --text:#e8eef7; --muted:#8b9bb4; --accent:#4f8cff; }
* { box-sizing: border-box; }
body { margin:0; min-height:100vh; font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: radial-gradient(1200px 600px at 20% -10%, #1b2a4a 0%, var(--bg) 55%); color: var(--text); display:flex; justify-content:center; padding: 48px 20px; }
main { width:min(720px, 100%); }
h1 { font-size: 34px; margin: 0 0 6px; letter-spacing: -0.02em; }
h1 span { color: var(--accent); }
.tag { color: var(--muted); margin: 0 0 28px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 20px; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
form { display:flex; flex-direction:column; gap: 12px; }
#url { width:100%; padding: 13px 14px; font-size: 15px; border-radius: 10px; border:1px solid var(--line); background:#0d131e; color:var(--text); outline: none; }
#url:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(79,140,255,.2); }
.row { display:flex; flex-wrap:wrap; gap: 12px; align-items:end; }
label { display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.06em; }
select, input[type=number] { padding: 9px 10px; border-radius: 9px; border:1px solid var(--line); background:#0d131e; color:var(--text); font-size:14px; min-width: 90px; }
button { margin-left:auto; padding: 11px 22px; border-radius: 10px; border: 0; background: var(--accent); color: white; font-weight: 600; font-size: 15px; cursor: pointer; }
button:disabled { opacity:.55; cursor: progress; }
.hint { color: var(--muted); font-size: 13px; margin: 12px 0 0; }
#error { margin-top: 16px; padding: 12px 14px; border-radius: 10px; background: rgba(255,107,107,.1); border: 1px solid rgba(255,107,107,.35); color: #ffc4c4; white-space: pre-wrap; }
#result { margin-top: 18px; display:none; }
#result.on { display:block; }
.preview { display:flex; justify-content:center; background: repeating-conic-gradient(#1a2332 0% 25%, #121a27 0% 50%) 50% / 24px 24px; border-radius: 12px; padding: 14px; border:1px solid var(--line); }
.preview img { max-width:100%; max-height: 420px; border-radius: 6px; display:block; }
.meta { display:flex; flex-wrap:wrap; align-items:center; gap: 10px 16px; margin-top: 14px; color: var(--muted); font-size: 13px; }
.meta a { margin-left:auto; padding: 10px 16px; border-radius: 9px; background:#1f7a4d; color: white; text-decoration:none; font-weight:600; }
footer { color: var(--muted); font-size: 12.5px; margin-top: 18px; }
[hidden] { display:none !important; }
</style>
</head>
<body>
<main>
  <h1>x<span>gif</span></h1>
  <p class="tag">Paste a link to a post on X that contains a GIF → get an optimized GIF back. No X API, no login.</p>
  <div class="card">
    <form id="form">
      <input id="url" name="url" type="text" inputmode="url" spellcheck="false" placeholder="https://x.com/user/status/…" autocomplete="off" required>
      <div class="row">
        <label>Max width <select id="width"><option value="480">480 px</option><option value="400">400 px</option><option value="360">360 px</option><option value="0">Original</option></select></label>
        <label>Max fps <select id="fps"><option value="20">20</option><option value="15">15</option><option value="12">12</option><option value="0">Original</option></select></label>
        <label>GIF # <input id="index" type="number" min="1" max="20" value="1"></label>
        <button id="go" type="submit">Get GIF</button>
      </div>
    </form>
    <p class="hint">Works with x.com, twitter.com and t.co links. GIFs are converted locally with ffmpeg + gifsicle.</p>
    <div id="error" hidden></div>
    <div id="result">
      <div class="preview"><img id="preview" alt="Converted GIF preview"></div>
      <div class="meta"><span id="meta"></span><a id="download" download>Download GIF</a></div>
    </div>
  </div>
  <footer>GIFs are fetched from X's public CDN via a free metadata mirror (fxtwitter). No X API is used.</footer>
</main>
<script>
const $ = (id) => document.getElementById(id);
let objectUrl = null;
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('url').value.trim();
  if (!url) return;
  $('go').disabled = true; $('go').textContent = 'Working…';
  $('error').hidden = true; $('result').classList.remove('on');
  const params = new URLSearchParams({ url, width: $('width').value, fps: $('fps').value, index: $('index').value || '1' });
  try {
    const res = await fetch('/api/gif?' + params.toString());
    if (!res.ok) {
      let message = 'Request failed (HTTP ' + res.status + ')';
      try {
        const j = await res.json();
        message = j.error?.message || message;
        if (j.error?.details) message += '\\n' + j.error.details;
      } catch {}
      throw new Error(message);
    }
    const meta = JSON.parse(decodeURIComponent(res.headers.get('X-Xgif-Meta') || '{}'));
    const blob = await res.blob();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(blob);
    $('preview').src = objectUrl;
    const dl = $('download');
    dl.href = objectUrl;
    dl.download = meta.filename || 'xgif.gif';
    const kb = (n) => n >= 1048576 ? (n / 1048576).toFixed(2) + ' MB' : (n / 1024).toFixed(0) + ' KB';
    const author = meta.source && meta.source.screenName
      ? (meta.source.authorName || '') + ' (@' + meta.source.screenName + ')'
      : 'post';
    $('meta').textContent = [author.trim(), meta.width + '×' + meta.height, meta.frames + ' frames', kb(meta.bytes)].join(' · ');
    $('result').classList.add('on');
  } catch (err) {
    $('error').textContent = err.message || String(err);
    $('error').hidden = false;
  } finally {
    $('go').disabled = false; $('go').textContent = 'Get GIF';
  }
});
</script>
</body>
</html>`;

function intParam(url: URL, name: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === '') return fallback;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new XgifError('USAGE', `"${name}" must be an integer.`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new XgifError('USAGE', `"${name}" must be between ${min} and ${max}.`);
  }
  return value;
}

function errorResponse(err: unknown): Response {
  if (isXgifError(err)) {
    const status =
      err.code === 'INVALID_URL' || err.code === 'USAGE'
        ? 400
        : err.code === 'NOT_FOUND' || err.code === 'NO_GIF'
          ? 404
          : err.code === 'UPSTREAM'
            ? 502
            : 500;
    return Response.json(
      { error: { code: err.code, message: err.message, details: err.details } },
      { status },
    );
  }
  return Response.json(
    { error: { code: 'INTERNAL', message: errorMessage(err) } },
    { status: 500 },
  );
}

export function startServer(opts: ServerOptions = {}) {
  const port = opts.port ?? 8787;
  const hostname = opts.hostname ?? '127.0.0.1';
  const server = Bun.serve({
    port,
    hostname,
    idleTimeout: 255,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
      }

      if (url.pathname === '/' || url.pathname === '/index.html') {
        return new Response(PAGE, {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }

      if (url.pathname === '/api/info') {
        try {
          const postUrl = url.searchParams.get('url') ?? '';
          if (!postUrl.trim()) throw new XgifError('USAGE', 'Missing "url" query parameter.');
          const info = await inspectPost(postUrl);
          return Response.json(info, { headers: { 'Cache-Control': 'no-store' } });
        } catch (err) {
          return errorResponse(err);
        }
      }

      if (url.pathname === '/api/gif') {
        try {
          const postUrl = url.searchParams.get('url') ?? '';
          if (!postUrl.trim()) throw new XgifError('USAGE', 'Missing "url" query parameter.');
          const width = intParam(url, 'width', DEFAULTS.width, 0, 1920);
          const fps = intParam(url, 'fps', DEFAULTS.fps, 0, 60);
          const colors = intParam(url, 'colors', DEFAULTS.colors, 2, 256);
          const lossy = intParam(url, 'lossy', DEFAULTS.lossy, 0, 500);
          const index = intParam(url, 'index', 1, 1, 50);
          const download = url.searchParams.get('download') === '1';

          const dir = await mkdtemp(join(tmpdir(), 'xgif-web-'));
          try {
            const result = await downloadGifs(postUrl, {
              out: dir,
              width,
              fps,
              colors,
              lossy,
              index,
            });
            const first = result.gifs[0];
            if (!first?.gifPath) throw new XgifError('CONVERT', 'No GIF was produced.');
            const bytes = await readFile(first.gifPath);
            const filename = basename(first.gifPath);
            const meta = encodeURIComponent(
              JSON.stringify({
                filename,
                bytes: bytes.byteLength,
                width: first.width,
                height: first.height,
                frames: first.frames,
                mp4Bytes: first.mp4Bytes,
                stats: first.stats,
                source: result.tweet,
              }),
            );
            return new Response(bytes, {
              headers: {
                'Content-Type': 'image/gif',
                'Content-Length': String(bytes.byteLength),
                'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${filename}"`,
                'Cache-Control': 'no-store',
                'X-Xgif-Meta': meta,
              },
            });
          } finally {
            await rm(dir, { recursive: true, force: true }).catch(() => {});
          }
        } catch (err) {
          return errorResponse(err);
        }
      }

      return new Response('Not found', { status: 404 });
    },
  });

  console.log(`xgif web UI listening on http://${hostname}:${server.port}`);
  return server;
}
