# xgif

**Turn a post link from X into an optimized GIF — entirely in your browser.**

No CLI, no backend, no build step, no X API key. Paste a link to an X post that
contains a native GIF and xgif hands you back an optimized `.gif` file. The
lookup, the video download, the conversion (ffmpeg.wasm) and the optimization
(gifsicle.wasm) all happen in your browser tab — the GIF is never uploaded
anywhere.

Live app: **https://nandkishorjadoun.github.io/xgif/**

## How it works

X hasn't served GIFs as GIFs for years: every "GIF" on X is a silent, looping
H.264 **MP4** hosted on `video.twimg.com` and played in a `<video>` tag. The
paid X API is only needed for official metadata access — not for the media
file itself. So xgif splits the problem in two:

1. **Find the MP4 without the X API**
   - The link is parsed for its numeric post id (`x.com`, `twitter.com`,
     `/i/status/`, `/i/web/status/`, `/user/statuses/`, scheme-less links,
     mirrors like `fxtwitter.com`, or a bare numeric id).
   - Metadata comes from **FxTwitter's public JSON API**
     (`api.fxtwitter.com/i/status/<id>`) — free, no key, no login, and it sends
     `Access-Control-Allow-Origin: *` so the browser can call it directly.
     **vxTwitter** is wired in as a best-effort fallback.
   - The response lists the post's media with `type: "gif"` and the MP4 URL(s);
     xgif picks the highest-bitrate MP4.
   - `t.co` short links **cannot** be expanded in the browser (t.co does not
     allow cross-origin redirects), so xgif detects them and explains how to
     copy the real `x.com/.../status/...` address instead.

2. **Download the video from the browser**
   - `video.twimg.com` allows cross-origin reads, **but returns 403 when the
     `Referer` is a localhost/other-site origin**. xgif fetches the MP4 with
     `referrerPolicy: 'no-referrer'`, streams it with progress, and retries
     transient failures once.

3. **Convert with ffmpeg.wasm (inside a Web Worker)**
   - The `@ffmpeg/ffmpeg` wrapper is vendored in [`vendor/ffmpeg/`](vendor/ffmpeg)
     (MIT, v0.12.15). The ~32 MB wasm core (`@ffmpeg/core@0.12.10`) is loaded
     from jsDelivr (unpkg as fallback) the first time it's needed, then served
     from the browser cache.
   - There is no ffprobe in the wasm build, so xgif probes by running
     `ffmpeg -i input.mp4` and parsing dimensions / fps / duration from its log.
   - One filter graph does the conversion:
     ```
     [0:v]fps=<max fps>,scale=<max width>:-2:flags=lanczos,split[s0][s1];
     [s0]palettegen=max_colors=<colors>:stats_mode=diff:reserve_transparent=0[p];
     [s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle
     ```
     - Caps are applied only downwards: a 400 px / 12 fps GIF is never upscaled
       or upsampled; `Original width` / `Original fps` lift the cap entirely.
     - One global palette for the whole clip (`stats_mode=diff`) avoids
       per-frame flicker and compresses better than ffmpeg's default encoder.
     - Bayer ordered dithering with `diff_mode=rectangle` keeps flat areas flat
       and makes the next step's job easier.
     - `-loop 0` makes the GIF loop forever.

4. **Shrink with gifsicle.wasm (inside a classic Web Worker)**
   - `gifsicle-wasm@1.100.0` (GPL-2.0) is loaded from a CDN on first use:
     `gifsicle.js` via `importScripts`, `gifsicle.wasm` via `fetch`.
   - Runs `gifsicle -O3 --lossy=120 -o out.gif in.gif` (lossy level is
     configurable through the API; `0` disables lossy mode).
   - On the author's test clip: raw ffmpeg GIF **2.42 MB** → gifsicle **1.33 MB**
     (45% smaller).
   - If gifsicle can't load or fails (content blocker, CDN outage, …), xgif
     falls back to the raw ffmpeg GIF and shows a note instead of failing.

5. **Download**
   - The final bytes become a `Blob` → object URL → `<img>` preview and a
     `Download GIF` link named `<screen_name>_<post_id>.gif` (with `_<n>` when
     the post has several GIFs).

## Run it locally

Everything is static files. Any static file server works; the repo ships a
tiny development server (static files only — no backend logic) so that ES
modules, workers and `.wasm` get the right MIME types:

```bash
bun run dev        # http://127.0.0.1:5173/   (PORT=8080 HOST=0.0.0.0 to change)
```

Or use anything else that serves the repository root:

```bash
python3 -m http.server 5173
# or just open index.html via any static host / GitHub Pages
```

> Opening `index.html` directly with `file://` will not work: browsers block ES
> modules and workers on `file://` URLs. Serve it over `http://localhost`.

No install step, no build step, no dependencies (`package.json` lists only
the dev server and test scripts; `vendor/ffmpeg/` is plain ESM checked in).

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| Max width | `480` px | Downscale to at most this width (Lanczos). `0` = original width. Never upscales. |
| Max fps | `20` | Cap the frame rate. `0` = original fps. Never upsamples. |
| Colors | `256` | Palette size: `256`, `128` or `64`. |
| GIF # in post | `1` | Which GIF to take when a post has several. |
| `lossy` (API only) | `120` | gifsicle `--lossy` level, `0`–`500`; `0` = lossless `-O3` only. |
| `index` (API only) | `1` | 1-based GIF index within the post. |

The pipeline is also usable as a plain ES module (e.g. from a browser console
or your own page):

```js
import { generateGif } from './src/pipeline.js';

const result = await generateGif(
  'https://x.com/troyyixq/status/2135347767434502449',
  { width: 400, fps: 12, colors: 128, lossy: 120 },
  { onEvent: (event) => console.log(event.type, event) },
);
// result.gifBytes  Uint8Array of the final GIF
// result.filename  "troyyixq_2135347767434502449.gif"
// plus stats: bytes, rawBytes, width, height, frames, sourceWidth, sourceFps,
// optimizer ("gifsicle" | "ffmpeg-only"), warning, elapsedMs, …
```

### Progress events

`generateGif(url, options, { onEvent })` emits:

`lookup` → `tweet` → `download-progress` (`loaded`, `total`) → `download-done`
(`bytes`) → `converter-loading` → `convert-progress` (`progress` 0–1) →
`optimize` (`bytes`) → (`optimize-skipped` `{ warning }` on fallback) → `done`
(`result`).

Errors are thrown as `XgifError` with a stable `code` (`INVALID_URL`,
`NOT_FOUND`, `UPSTREAM`, `NO_GIF`, `DOWNLOAD`, `CONVERTER_LOAD`, `CONVERT`,
`BAD_OPTIONS`) and an optional human-readable `details` hint.

## Tests

```bash
bun test
```

**Pure unit tests only — no mocks, no network, no browser, no Wasm.** They
cover the deterministic logic:

- [`tests/xurl.test.js`](tests/xurl.test.js) — post-link parsing, t.co detection,
  `INVALID_URL` hints
- [`tests/format.test.js`](tests/format.test.js) — byte formatting, target
  width/fps capping (never upscale), ffmpeg filter construction, ffmpeg probe
  log parsing, filename generation, GIF header/block inspection (dims + frames)
- [`tests/providers.test.js`](tests/providers.test.js) — FxTwitter / vxTwitter
  response normalization, MP4 variant selection, GIF vs video/photo handling
- [`tests/pipeline.test.js`](tests/pipeline.test.js) — option defaults and
  validation
- [`tests/errors.test.js`](tests/errors.test.js) — error wrapper behaviour

The full browser pipeline (metadata fetch → MP4 download → ffmpeg.wasm →
gifsicle.wasm → download) is exercised end-to-end in a real browser, not with
mocked modules.

## Limitations

- **Requires a network connection** — to `api.fxtwitter.com` for metadata, to
  `video.twimg.com` for the MP4, and to a CDN (jsDelivr / unpkg) the first time
  for the ffmpeg.wasm (~32 MB) and gifsicle.wasm (~320 KB) cores.
- **No `t.co` links** — copy the expanded `x.com/.../status/...` URL.
- **Depends on FxTwitter** (and vxTwitter as fallback) — if those mirrors are
  blocked or down, the lookup fails with a clear `UPSTREAM` error. No official
  X API is ever used.
- **Native GIFs only** — posts containing only a regular video or photos return
  a friendly `NO_GIF` error.
- **Modern browser** — needs ES modules, Web Workers, WebAssembly and
  `AbortSignal.timeout` (any current Chrome, Edge, Firefox or Safari).
- **Big GIFs can be slow / memory-hungry** — ffmpeg.wasm is single-threaded
  WebAssembly, so very long or very large clips can take a while; everything
  runs in a tab (the tab must stay open).
- **Lossy mode is lossy** — `--lossy=120` trades some dithering/colour detail
  for roughly 40–50% smaller files. Lower it via the `lossy` option for higher
  fidelity (e.g. `60` or `0`).

## Project layout

```
index.html                 static page + UI markup
styles.css                 dark theme, responsive layout
src/
  app.js                   UI wiring (form → pipeline → progress/result/error)
  pipeline.js              the whole in-browser pipeline + progress events
  xurl.js                  parse X/Twitter/mirror links & bare ids
  providers.js             FxTwitter (primary) + vxTwitter (fallback) metadata
  ffmpeg.js                load ffmpeg.wasm, probe, convert to GIF
  gifsicle.js              main-thread client for the optimizer worker
  gifsicle-worker.js       classic worker: loads + runs gifsicle.wasm
  format.js                pure helpers: targets, filter, probe parser, GIF inspector
  errors.js                XgifError + helpers
vendor/ffmpeg/             vendored @ffmpeg/ffmpeg@0.12.15 ESM wrapper (MIT)
scripts/dev.js             tiny static dev server (`bun run dev`)
tests/                     pure unit tests (`bun test`)
```

There is no CLI and no server-side conversion code. `scripts/dev.js` only
serves static files for local development; deploying means copying the static
files (`index.html`, `styles.css`, `src/`, `vendor/`) to any static host.

## Deploying

The repository root is the site root. GitHub Pages is enabled on `main`
(deploy from branch, `/` root), so every push to `main` publishes the app at
`https://nandkishorjadoun.github.io/xgif/`. Netlify, Cloudflare Pages, Vercel
or any bucket that serves static files with correct MIME types works too
(no build command, publish directory `.`).

## Credits & licenses

- **[FxTwitter](https://github.com/FixTweet/FxTwitter)** — public post metadata.
- **[@ffmpeg/ffmpeg](https://github.com/ffmpegwasm/ffmpeg.wasm)** `0.12.15`
  (MIT) — wrapper vendored in `vendor/ffmpeg/`; **@ffmpeg/core** `0.12.10`
  (MIT) is loaded from CDN at runtime.
- **[gifsicle-wasm](https://www.npmjs.com/package/gifsicle-wasm)** `1.100.0`
  (GPL-2.0-only) by [ysamlan](https://github.com/ysamlan/gifsicle-bin), built
  from [gifsicle](https://www.lcdf.org/gifsicle/) by Eddie Kohler — loaded from
  CDN at runtime as a separate worker.
- See [`vendor/README.md`](vendor/README.md) for exact versions, hashes and
  provenance.

This project is not affiliated with X Corp.
