/**
 * Classic Web Worker (loaded via `new Worker(url)`, not a module) that runs
 * gifsicle.wasm to shrink the GIF that ffmpeg produced.
 *
 * gifsicle-wasm is not vendored: both `gifsicle.js` and `gifsicle.wasm`
 * (~64 KB + ~260 KB) are fetched from a CDN on first use, once per worker.
 * Being a classic script, `gifsicle.js` can be pulled in with importScripts()
 * and exposes `createGifsicle` on the worker global.
 */
const GIFSICLE_VERSION = '1.100.0';
const CDN_BASES = ['https://cdn.jsdelivr.net/npm', 'https://unpkg.com'];

let modulePromise = null;

async function loadGifsicle() {
  if (modulePromise) return modulePromise;

  modulePromise = (async () => {
    let lastError = null;
    for (const base of CDN_BASES) {
      try {
        importScripts(`${base}/gifsicle-wasm@${GIFSICLE_VERSION}/dist/gifsicle.js`);
        if (typeof createGifsicle !== 'function') {
          throw new Error('gifsicle.js did not define createGifsicle');
        }
        const response = await fetch(
          `${base}/gifsicle-wasm@${GIFSICLE_VERSION}/dist/gifsicle.wasm`,
        );
        if (!response.ok) throw new Error(`gifsicle.wasm HTTP ${response.status}`);
        const wasmBinary = await response.arrayBuffer();
        return await createGifsicle({ wasmBinary });
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error(`gifsicle.wasm could not be loaded (${describe(lastError)})`);
  })();

  try {
    return await modulePromise;
  } catch (err) {
    modulePromise = null;
    throw err;
  }
}

function describe(err) {
  if (!err) return 'unknown error';
  if (typeof err === 'object' && typeof err.status === 'number') {
    return `gifsicle exited with code ${err.status}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Run gifsicle with argv; returns the output GIF bytes. */
function runGifsicle(mod, lossy, id) {
  const inputPath = `/xgif-in-${id}.gif`;
  const outputPath = `/xgif-out-${id}.gif`;

  const args = ['gifsicle', '-O3'];
  if (lossy > 0) args.push(`--lossy=${lossy}`);
  args.push('-o', outputPath, inputPath);

  const argv = mod._malloc((args.length + 1) * 4);
  const strings = [];
  try {
    for (let i = 0; i < args.length; i++) {
      const ptr = mod.stringToNewUTF8(args[i]);
      strings.push(ptr);
      mod.setValue(argv + i * 4, ptr, 'i32');
    }
    mod.setValue(argv + args.length * 4, 0, 'i32');

    let code = 0;
    try {
      code = mod._run_gifsicle(args.length, argv);
    } catch (err) {
      code = typeof err?.status === 'number' ? err.status : 1;
      if (code === 0) code = 1;
    }
    if (code !== 0) throw new Error(`gifsicle exited with code ${code}`);

    const output = mod.FS.readFile(outputPath);
    if (!output.length) throw new Error('gifsicle produced an empty file');
    // readFile returns a fresh Uint8Array, so it is safe to hand off.
    return output instanceof Uint8Array ? output : new Uint8Array(output);
  } finally {
    for (const ptr of strings) {
      try {
        mod._free(ptr);
      } catch {
        /* ignore */
      }
    }
    try {
      mod._free(argv);
    } catch {
      /* ignore */
    }
    for (const path of [inputPath, outputPath]) {
      try {
        mod.FS.unlink(path);
      } catch {
        /* ignore */
      }
    }
  }
}

self.onmessage = async (event) => {
  const { id, gif, lossy } = event.data || {};
  try {
    const mod = await loadGifsicle();
    const input = gif instanceof Uint8Array ? gif : new Uint8Array(gif);
    mod.FS.writeFile(`/xgif-in-${id}.gif`, input);
    const output = runGifsicle(mod, Number(lossy) || 0, id);
    self.postMessage({ id, ok: true, gif: output }, [output.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: describe(err) });
  }
};
