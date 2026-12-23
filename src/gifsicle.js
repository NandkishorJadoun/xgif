import { XgifError, errorMessage } from './errors.js';

/**
 * Main-thread client for gifsicle-worker.js.
 *
 * One worker is created lazily and reused; if it crashes or times out it is
 * terminated, and the next optimizeGif() call starts a fresh one.
 */
const TIMEOUT_MS = 60_000;

let worker = null;
let nextId = 1;
const pending = new Map();

function failAll(error) {
  for (const entry of pending.values()) entry.reject(error);
  pending.clear();
}

function getWorker() {
  if (worker) return worker;

  worker = new Worker(new URL('./gifsicle-worker.js', import.meta.url));
  worker.onmessage = (event) => {
    const { id, ok, gif, error } = event.data || {};
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (ok) {
      entry.resolve(gif instanceof Uint8Array ? gif : new Uint8Array(gif));
    } else {
      entry.reject(new XgifError('OPTIMIZE', 'gifsicle could not optimize the GIF.', error || 'unknown error'));
    }
  };
  worker.onerror = (event) => {
    const detail = event?.message || 'the optimizer worker crashed';
    failAll(new XgifError('OPTIMIZE', 'The GIF optimizer stopped unexpectedly.', detail));
    try {
      worker?.terminate();
    } catch {
      /* ignore */
    }
    worker = null;
  };
  return worker;
}

/**
 * Losslessly (and, with lossy > 0, lossily) optimize GIF bytes with gifsicle.wasm.
 * Resolves with the optimized bytes. The input array is NOT transferred, so the
 * caller can still fall back to it if this rejects.
 */
export function optimizeGif(gif, { lossy = 120, timeoutMs = TIMEOUT_MS } = {}) {
  const bytes = gif instanceof Uint8Array ? gif : new Uint8Array(gif);
  if (!bytes.length) return Promise.reject(new XgifError('OPTIMIZE', 'There are no GIF bytes to optimize.'));

  let w;
  try {
    w = getWorker();
  } catch (err) {
    return Promise.reject(
      new XgifError('OPTIMIZE', 'This browser could not start the GIF optimizer.', errorMessage(err)),
    );
  }

  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new XgifError('OPTIMIZE', 'The GIF optimizer timed out.', `No answer after ${timeoutMs} ms.`));
      try {
        w.terminate();
      } catch {
        /* ignore */
      }
      if (worker === w) worker = null;
    }, timeoutMs);

    pending.set(id, {
      resolve: (out) => {
        clearTimeout(timer);
        resolve(out);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });

    // Structured clone (no transfer list): rawGif must stay usable as a fallback.
    w.postMessage({ id, gif: bytes, lossy: Number(lossy) || 0 });
  });
}
