#!/usr/bin/env bun
import { EXIT_CODES, XgifError, errorMessage, isXgifError } from './errors.ts';
import type { TweetInfo } from './providers.ts';
import { DEFAULTS, downloadGifs, inspectPost, type GifOutput, type RunResult } from './xgif.ts';

const VERSION = '1.0.0';

const HELP = `xgif — turn a post link from X into an optimized GIF (no X API)

Usage:
  xgif <post-url> [options]        Download + convert GIF(s) from a post
  xgif info <post-url> [--json]    Show post/GIF metadata without downloading
  xgif serve [--port 8787]         Start the local web UI
  xgif --help | --version

Options:
  -o, --out <path>     Output .gif file (single GIF) or directory (default: ./out)
  -w, --width <px>     Max GIF width; never upscales (default: 480, 0 = original)
      --fps <n>        Max GIF frame rate (default: 20, 0 = original)
  -c, --colors <n>     Palette colors, 2-256 (default: 256)
      --lossy <n>      gifsicle lossy level, 0 = off (default: 120)
      --index <n>      Only this GIF in the post (1-based)
      --keep-mp4       Also save the source MP4 next to the GIF
      --json           Machine-readable JSON output
  -h, --help           Show this help
  -v, --version        Show version

Examples:
  xgif https://x.com/user/status/1234567890
  xgif https://x.com/user/status/1234567890 -o cat.gif
  xgif https://x.com/user/status/1234567890 --width 360 --fps 15 --lossy 200 --keep-mp4
  xgif serve --port 8787
`;

const VALUE_FLAGS = new Set(['out', 'width', 'fps', 'colors', 'lossy', 'index', 'port', 'hostname']);
const BOOLEAN_FLAGS = new Set(['help', 'version', 'json', 'keep-mp4']);
const ALIASES: Record<string, string> = {
  '-o': 'out',
  '-w': 'width',
  '-c': 'colors',
  '-p': 'port',
  '-h': 'help',
  '-v': 'version',
};

interface ParsedArgs {
  command: 'download' | 'info' | 'serve';
  positionals: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  let onlyPositionals = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (onlyPositionals) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      onlyPositionals = true;
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      if (!name) throw new XgifError('USAGE', 'Invalid option "--".');
      if (VALUE_FLAGS.has(name)) {
        if (eq !== -1) {
          flags.set(name, token.slice(eq + 1));
        } else {
          const value = argv[++i];
          if (value === undefined) throw new XgifError('USAGE', `Option --${name} needs a value.`);
          flags.set(name, value);
        }
      } else if (!BOOLEAN_FLAGS.has(name)) {
        throw new XgifError('USAGE', `Unknown option --${name}. Try --help.`);
      } else if (eq !== -1) {
        throw new XgifError('USAGE', `Option --${name} does not take a value.`);
      } else {
        flags.set(name, true);
      }
      continue;
    }
    if (token.startsWith('-') && token.length > 1) {
      const name = ALIASES[token];
      if (!name) throw new XgifError('USAGE', `Unknown option ${token}. Try --help.`);
      if (VALUE_FLAGS.has(name)) {
        const value = argv[++i];
        if (value === undefined) throw new XgifError('USAGE', `Option ${token} needs a value.`);
        flags.set(name, value);
      } else {
        flags.set(name, true);
      }
      continue;
    }
    positionals.push(token);
  }

  let command: ParsedArgs['command'] = 'download';
  if (positionals[0] === 'info' || positionals[0] === 'serve' || positionals[0] === 'download') {
    command = positionals.shift() as ParsedArgs['command'];
  }
  return { command, positionals, flags };
}

function numberFlag(flags: Map<string, string | true>, name: string): number | undefined {
  const raw = flags.get(name);
  if (raw === undefined) return undefined;
  if (raw === true || raw.trim() === '') throw new XgifError('USAGE', `Option --${name} needs a numeric value.`);
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new XgifError('USAGE', `Option --${name} expects a number, got "${raw}".`);
  return value;
}

function stringFlag(flags: Map<string, string | true>, name: string): string | undefined {
  const raw = flags.get(name);
  if (raw === undefined) return undefined;
  if (raw === true) throw new XgifError('USAGE', `Option --${name} needs a value.`);
  return raw;
}

export function humanBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`;
}

function authorLine(tweet: { screenName?: string; authorName?: string }): string {
  if (tweet.authorName && tweet.screenName) return `${tweet.authorName} (@${tweet.screenName})`;
  if (tweet.screenName) return `@${tweet.screenName}`;
  return 'unknown author';
}

function printTweetInfo(info: TweetInfo): void {
  const lines: string[] = [];
  lines.push(`Post    ${info.url}`);
  lines.push(`Author  ${authorLine(info)}`);
  lines.push(`Text    ${info.text ? info.text.replace(/\s+/g, ' ').slice(0, 160) : '(none)'}`);
  lines.push(`GIFs    ${info.gifs.length}`);
  info.gifs.forEach((gif, i) => {
    const dims = gif.width && gif.height ? `${gif.width}x${gif.height}  ` : '';
    lines.push(`  ${i + 1}. ${dims}${gif.url}`);
  });
  lines.push(`Other   ${info.otherMedia.length ? info.otherMedia.join(', ') : 'none'}`);
  lines.push(`Source  ${info.source}`);
  console.log(lines.join('\n'));
}

function printDownloadSummary(result: RunResult, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.infoOnly) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const out: string[] = [];
  out.push(`✔ ${authorLine(result.tweet)} — ${result.tweet.url}`);
  for (const gif of result.gifs) {
    out.push(`  ${gif.gifPath}`);
    const parts: string[] = [`${gif.width}x${gif.height}`, `${gif.frames} frame${gif.frames === 1 ? '' : 's'}`, humanBytes(gif.bytes!)];
    const stat = gif.stats;
    if (stat) {
      const src = `${humanBytes(stat.sourceBytes)} source MP4`;
      const srcDims = `${stat.sourceWidth}x${stat.sourceHeight}${stat.sourceFps ? ` @ ${stat.sourceFps} fps` : ''}`;
      const secs = stat.sourceDurationSec ? ` · ${stat.sourceDurationSec}s` : '';
      out.push(`  ${parts.join(' · ')}  (from ${src} · ${srcDims}${secs} · converted in ${(stat.conversionMs / 1000).toFixed(1)}s)`);
    } else {
      out.push(`  ${parts.join(' · ')}`);
    }
    if (gif.mp4Path) out.push(`  source video kept at ${gif.mp4Path}`);
  }
  console.log(out.join('\n'));
}

function printError(err: unknown, json: boolean): number {
  if (isXgifError(err)) {
    if (json) {
      console.error(JSON.stringify({ error: { code: err.code, message: err.message, details: err.details } }));
    } else {
      console.error(`✖ ${err.message}`);
      if (err.details) console.error(`  ${err.details}`);
    }
    return EXIT_CODES[err.code];
  }
  const message = errorMessage(err);
  if (json) console.error(JSON.stringify({ error: { code: 'UNEXPECTED', message } }));
  else console.error(`✖ Unexpected error: ${message}`);
  return 1;
}

export async function main(argv: string[]): Promise<number> {
  let json = argv.includes('--json');
  try {
    const { command, positionals, flags } = parseArgs(argv);
    json = flags.get('json') === true;

    if (flags.get('help') === true || positionals[0] === 'help') {
      console.log(HELP);
      return 0;
    }
    if (flags.get('version') === true) {
      console.log(`xgif ${VERSION}`);
      return 0;
    }

    if (command === 'serve') {
      const port = numberFlag(flags, 'port') ?? 8787;
      const hostname = stringFlag(flags, 'hostname') ?? '127.0.0.1';
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new XgifError('USAGE', '--port must be an integer between 0 and 65535.');
      }
      const { startServer } = await import('./server.ts');
      startServer({ port, hostname });
      return -1; // keep running
    }

    if (command === 'info') {
      const url = positionals[0];
      if (!url) throw new XgifError('USAGE', 'Missing post URL. Usage: xgif info <post-url>');
      if (positionals.length > 1) throw new XgifError('USAGE', 'Expected exactly one post URL.');
      const info = await inspectPost(url);
      if (json) console.log(JSON.stringify(info, null, 2));
      else printTweetInfo(info);
      return 0;
    }

    // download
    if (!positionals.length) {
      throw new XgifError('USAGE', 'Missing post URL. Try: xgif <post-url>  (or --help)');
    }
    if (positionals.length > 1) {
      throw new XgifError('USAGE', 'Expected exactly one post URL.');
    }
    const url = positionals[0];
    const width = numberFlag(flags, 'width');
    const fps = numberFlag(flags, 'fps');
    const colors = numberFlag(flags, 'colors');
    const lossy = numberFlag(flags, 'lossy');
    const index = numberFlag(flags, 'index');
    const out = stringFlag(flags, 'out');

    if (width !== undefined && !Number.isInteger(width)) throw new XgifError('USAGE', '--width must be an integer.');
    if (colors !== undefined && !Number.isInteger(colors)) throw new XgifError('USAGE', '--colors must be an integer.');
    if (index !== undefined && !Number.isInteger(index)) throw new XgifError('USAGE', '--index must be an integer.');

    const verbose = !json;
    if (verbose) process.stderr.write('→ Looking up post…\n');

    const result = await downloadGifs(url, {
      out,
      width,
      fps,
      colors,
      lossy,
      index,
      keepMp4: flags.get('keep-mp4') === true,
      onEvent: (event) => {
        if (!verbose) return;
        switch (event.type) {
          case 'tweet': {
            const count = event.tweet.gifs.length;
            process.stderr.write(
              `  ${authorLine(event.tweet)} · ${count ? `${count} GIF${count === 1 ? '' : 's'}` : 'no GIF'} · via ${event.tweet.source}\n`,
            );
            break;
          }
          case 'download':
            process.stderr.write(`  [${event.index}/${event.total}] Downloading GIF video from X…\n`);
            break;
          case 'convert':
            process.stderr.write(`  [${event.index}/${event.total}] Converting to optimized GIF (max ${width ?? DEFAULTS.width}px, ${fps ?? DEFAULTS.fps} fps)…\n`);
            break;
          case 'done':
            process.stderr.write(`  [${event.index}/${event.total}] Wrote ${event.output.gifPath} (${humanBytes(event.output.bytes!)})\n`);
            break;
        }
      },
    });

    printDownloadSummary(result, json);
    return 0;
  } catch (err) {
    return printError(err, json);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => {
    if (code >= 0) process.exit(code);
  });
}
