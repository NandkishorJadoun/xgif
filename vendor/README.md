# Vendored third-party code

Everything in `vendor/` is unmodified upstream code, checked in so the app has
no build step and no `npm install`.

## `vendor/ffmpeg/` — @ffmpeg/ffmpeg 0.12.15 (ESM build)

- **Package:** [`@ffmpeg/ffmpeg@0.12.15`](https://www.npmjs.com/package/@ffmpeg/ffmpeg/v/0.12.15)
- **License:** MIT
- **Source:** `https://registry.npmjs.org/@ffmpeg/ffmpeg/-/ffmpeg-0.12.15.tgz`
  (tarball sha256 `c8a23365fb39b46d3d1d9baa2e74b522d00ce5d57e8b20471ad2665eaad38e3e`)
- **Files copied verbatim** from `package/dist/esm/*.js`:

| File | sha256 |
| --- | --- |
| `classes.js` | `7a829c898bdbc3a8806652a5502d9101178ce4e988a2c50b3abc1306ce4fc919` |
| `const.js` | `9e3bc9dd84781c81daf459e2c46eeec815edac35089832681d9a9a0f383060d0` |
| `errors.js` | `619310d7ef5fe5fefa0a31927db862b7c291713cfef4d71753fa8aafd18f4db6` |
| `index.js` | `cad19572420f7ead17272082d9582ebaed7f2856e19875542f83daf8d25d3b5d` |
| `types.js` | `72f80e6fd44fcd18b55c9a0deb3bc70b9bb37480cf969045ca4521f5a11300f5` |
| `utils.js` | `8c2e0e16445f8d3a0acbb812f2c60541a92c88ed0bf9ffe96c52e7fb6c8b1d72` |
| `worker.js` | `feff0ac937ea225e997e1fae997a74f8b8d572423a526da59eb56624b1f3cde7` |

`src/ffmpeg.js` imports `FFmpeg` from `vendor/ffmpeg/index.js` and points
`load()` at the matching wasm core, **@ffmpeg/core@0.12.10** (MIT), which is
*not* vendored (~32 MB) and is fetched at runtime from:

- `https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.js`
- `https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/ffmpeg-core.wasm`

with `https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm/…` as a fallback.
The @ffmpeg/ffmpeg worker (`worker.js`, loaded as a module worker) `import()`s
the ESM core and caches it via the browser's HTTP cache.

## Not vendored: gifsicle-wasm 1.100.0

- **Package:** [`gifsicle-wasm@1.100.0`](https://www.npmjs.com/package/gifsicle-wasm/v/1.100.0)
- **License:** GPL-2.0-only (gifsicle by Eddie Kohler; wasm build by
  [ysamlan/gifsicle-bin](https://github.com/ysamlan/gifsicle-bin))
- **Source:** `https://registry.npmjs.org/gifsicle-wasm/-/gifsicle-wasm-1.100.0.tgz`
  (tarball sha256 `fc6f4b6fad986cc732433bfeae35bbaa94aeb62e8b00996017b2901e42d8630f`)
- **Loaded at runtime from CDN** by `src/gifsicle-worker.js` (a classic Web
  Worker, isolated from the page):
  - `https://cdn.jsdelivr.net/npm/gifsicle-wasm@1.100.0/dist/gifsicle.js`
  - `https://cdn.jsdelivr.net/npm/gifsicle-wasm@1.100.0/dist/gifsicle.wasm`
  - same paths on `https://unpkg.com` as fallback (jsDelivr redirects its
    `+esm` / package paths; the plain `dist/` paths above are served directly).

If gifsicle.wasm fails to load, xgif keeps the raw ffmpeg GIF and shows a note.

## Runtime services

- **FxTwitter** — `https://api.fxtwitter.com/i/status/<id>` (public JSON API,
  no key). Primary post-metadata provider.
- **vxTwitter** — `https://api.vxtwitter.com/<user>/status/<id>` (best-effort
  fallback).
- **video.twimg.com** — hosts the MP4 files; fetched with
  `referrerPolicy: 'no-referrer'`.
