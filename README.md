# xgif

Turn a post link from X into an **optimized GIF** — without the X API, a login, or an API key.

Paste a link like `https://x.com/user/status/1234567890` (or a `t.co` short link) and xgif gives you
a real `.gif` file, sized for sharing.

```
$ xgif https://x.com/GrimboGrim/status/1839019491835129889
→ Looking up post…
  GrimboGrim (Comms closed) (@GrimboGrim) · 1 GIF · via fxtwitter
  [1/1] Downloading GIF video from X…
  [1/1] Converting to optimized GIF (max 480px, 20 fps)…
  [1/1] Wrote out/GrimboGrim_1839019491835129889.gif (294 KB)
✔ GrimboGrim (Comms closed) (@GrimboGrim) — https://x.com/GrimboGrim/status/1839019491835129889
  out/GrimboGrim_1839019491835129889.gif
  480x216 · 8 frames · 294 KB  (from 95.2 KB source MP4 · 1280x578 @ 10 fps · 0.8s · converted in 0.5s)
```

## How it works (and why there is no X API bill)

X has not served GIFs as GIFs for years: every "GIF" on X is really a silent, looping **H.264 MP4**
hosted on `video.twimg.com`. So downloading the "GIF" is two problems:

1. **Find the MP4 URL for a post** — the paid X API is not needed for this. The public JSON API of
   [FxTwitter](https://github.com/FixTweet/FxTwitter) (`api.fxtwitter.com`) exposes the same post
   metadata that powers its link previews, for free and without a key. xgif uses it first and falls
   back to two other free mirrors (vxTwitter's public JSON API, then X's own public embed/syndication
   endpoint) in case one is down or rate-limited.
2. **Turn the MP4 into an optimized GIF** — done locally with `ffmpeg` + `gifsicle`:
   - probe the source (width, height, fps, duration) with `ffprobe`;
   - cap width (default 480 px) and frame rate (default 20 fps) — never upscaling or upsampling;
   - build one global color palette for the whole clip with `palettegen` (`stats_mode=diff`), then
     map every frame onto it with `paletteuse` using ordered (Bayer) dithering, which compresses
     better than ffmpeg's default GIF path and avoids per-frame flicker;
   - finish with `gifsicle -O3 --lossy=120`, which shrinks frame diffs and drops redundant pixels;
   - write an infinitely looping GIF (`loop 0`) and report the before/after sizes.

Nothing in this chain touches `api.x.com` / `api.twitter.com`, so there is no pay-per-use cost.
The only network requests are: the metadata mirror, and a plain GET of the MP4 from
`video.twimg.com` (the same CDN request your browser makes when you play the GIF).

> **Note:** FxTwitter/vxTwitter/syndication are unofficial, best-effort services. If they are down
> or blocked on your network, xgif fails with a clear `UPSTREAM` error instead of silently producing
> nothing. The download itself (`video.twimg.com`) is X's own public CDN.

## Requirements

- [Bun](https://bun.sh) 1.1+ (runs the TypeScript directly; no build step, no npm dependencies)
- `ffmpeg` + `ffprobe` and `gifsicle` on `PATH`:

```bash
sudo apt-get install -y ffmpeg gifsicle     # Debian / Ubuntu
brew install ffmpeg gifsicle                # macOS
```

## Usage

```bash
bun run src/cli.ts <post-url> [options]     # or: bun run start <post-url> ...
bun run src/cli.ts info <post-url>          # show metadata without downloading
bun run src/cli.ts serve --port 8787        # local web UI at http://127.0.0.1:8787
```

Accepted links: `x.com`, `twitter.com`, `mobile.x.com`, `/i/status/…`, `/i/web/status/…`,
`fxtwitter.com` / `vxtwitter.com` / `fixupx.com` links, `t.co/…` short links, or a bare numeric
status id.

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `-o, --out <path>` | `./out/` | Output **directory**, or an exact `.gif` **file** when the path ends in `.gif` |
| `-w, --width <px>` | `480` | Max GIF width; `0` keeps the original. Never upscales. |
| `--fps <n>` | `20` | Max GIF frame rate; `0` keeps the original. Never upsamples. |
| `-c, --colors <n>` | `256` | Palette size, 2–256 |
| `--lossy <n>` | `120` | `gifsicle --lossy` level, `0` disables lossy optimization |
| `--index <n>` | all GIFs | Only the n-th GIF in the post (1-based) |
| `--keep-mp4` | off | Also save the source MP4 next to the GIF |
| `--json` | off | Print a machine-readable JSON result |
| `-h, --help` / `-v, --version` | | |

Output files are named `<screen_name>_<post_id>.gif` (or `…_1.gif`, `…_2.gif` when a post has
several GIFs).

### Examples

```bash
# default: 480 px max width, 20 fps max, lossy 120, saved to ./out/
bun run src/cli.ts https://x.com/GrimboGrim/status/1839019491835129889

# write a specific file and keep the source MP4 for reference
bun run src/cli.ts https://x.com/GrimboGrim/status/1839019491835129889 -o kirby.gif --keep-mp4

# smaller file for chat/email limits
bun run src/cli.ts https://x.com/GrimboGrim/status/1839019491835129889 -w 360 --fps 15 --lossy 200

# metadata only (no ffmpeg needed)
bun run src/cli.ts info https://x.com/GrimboGrim/status/1839019491835129889 --json
```

### Tuning size vs. quality

GIF is an old format and busy, photographic footage balloons: a 3.8 s, 540×400, 20 fps clip can
go from a 290 KB MP4 to a 5–6 MB GIF at the defaults. The defaults lean towards quality; when you
need a smaller file, in order of impact:

1. `--width 360` (or `400`) — fewer pixels helps roughly quadratically;
2. `--fps 15` (or `12`) — each frame dropped removes a whole GIF frame;
3. `--lossy 200` — usually 5–15 % smaller with little visible change;
4. `--colors 128` — smaller palette, slightly banded gradients.

Pixel-art and flat-color GIFs (like the example above) compress very well and rarely need tuning.

### JSON output

`--json` prints one JSON object:

```json
{
  "tweet": { "id": "…", "url": "https://x.com/…", "screenName": "…", "source": "fxtwitter" },
  "gifs": [
    {
      "index": 1, "tweetIndex": 1,
      "sourceUrl": "https://video.twimg.com/tweet_video/….mp4",
      "gifPath": "out/GrimboGrim_1839019491835129889.gif",
      "bytes": 301563, "width": 480, "height": 216, "frames": 8,
      "targetWidth": 480, "targetFps": 10, "mp4Bytes": 97460,
      "conversionMs": 480,
      "stats": { "…": "full source/target stats" }
    }
  ],
  "infoOnly": false
}
```

On failure the exit code is non-zero (2 usage/link, 3 not found/no GIF, 4 upstream, 5 missing
tools, 6 download/convert/IO) and, with `--json`, a JSON error goes to stderr.

## Web UI

`bun run src/cli.ts serve` (or `bun run serve`) starts a tiny local app on `http://127.0.0.1:8787`:
paste a post link, pick max width / fps / GIF number, and you get an inline preview plus a
**Download GIF** button.

- `GET /api/gif?url=<post-url>&width=480&fps=20&index=1` → `image/gif` bytes
  (`download=1` switches `Content-Disposition` to `attachment`). Metadata about the result is in the
  URL-encoded `X-Xgif-Meta` response header.
- `GET /api/info?url=<post-url>` → post metadata and GIF source URLs as JSON.

The server binds to localhost by default and only accepts post links on X / mirror hosts (it never
fetches arbitrary URLs), so it is safe to expose through a tunnel while you need it. If you publish
it publicly, consider putting your own auth/rate limit in front.

## Library

```ts
import { downloadGifs } from './src/xgif.ts';

const result = await downloadGifs('https://x.com/user/status/1234567890123456789', {
  out: 'gifs/',        // directory, or a file path ending in .gif
  width: 480,
  fps: 20,
  lossy: 120,
  onEvent: (e) => console.error(e.type),
});
console.log(result.gifs[0].gifPath);
```

## Project layout

```
src/
  url.ts        parse post links, resolve t.co short links
  providers.ts  fxtwitter → vxtwitter → X syndication, GIF/MP4 extraction
  gif.ts        ffprobe, ffmpeg palette pipeline, gifsicle, tool checks
  xgif.ts       orchestration: metadata → download → convert → files
  cli.ts        command-line interface
  server.ts     local web UI + JSON/gif endpoints
  errors.ts     error codes and CLI exit codes
tests/          73 tests: URL parsing, provider parsing/fallbacks, real ffmpeg/gifsicle
                conversion (generated test clip), full mocked end-to-end runs, CLI behaviour
```

Run the tests with `bun test` (the ffmpeg/gifsicle tests are skipped automatically if the tools
are not installed).

## Limitations

- **Native GIFs only.** A regular X video (MP4 with sound) is reported as "not a GIF" rather than
  converted. GIFs inside quoted posts are not scanned.
- **Public mirrors can wobble.** If all three metadata providers fail, you get `UPSTREAM` with the
  per-provider reason (e.g. `vxtwitter: HTTP 403; syndication: HTTP 403`). Deleting/private/
  age-restricted posts may be reported as `NOT_FOUND`.
- **No X login or cookies** are used, so nothing here depends on your account or risks it.
- Respect creators' rights and X's terms when you download and re-share media.
