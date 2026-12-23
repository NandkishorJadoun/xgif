import { generateGif } from './pipeline.js';
import { isXgifError, errorMessage } from './errors.js';
import { URL_HINT } from './xurl.js';
import { humanBytes } from './format.js';

/** Short Kirby GIF — quick to convert, so it makes a good one-click demo. */
const EXAMPLE_URL = 'https://x.com/GrimboGrim/status/1839019491835129889';

const STEPS = ['lookup', 'download', 'convert', 'optimize'];

const $ = (id) => document.getElementById(id);

const form = $('gif-form');
const urlInput = $('post-url');
const submitBtn = $('submit-btn');
const submitLabel = submitBtn.querySelector('.btn-label');
const exampleBtn = $('example-btn');

const progressPanel = $('progress');
const progressLabel = $('progress-label');
const progressPercent = $('progress-percent');
const progressBar = $('progress-bar');
const progressFill = $('progress-fill');
const stepEls = [...document.querySelectorAll('.step')];

const errorPanel = $('error');
const errorMessageEl = $('error-message');
const errorDetailsEl = $('error-details');

const resultPanel = $('result');
const previewImg = $('preview-img');
const resultLink = $('result-link');
const resultText = $('result-text');
const resultWarning = $('result-warning');
const downloadLink = $('download-link');
const resultFilename = $('result-filename');

let busy = false;
let objectUrl = null;

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function formatRate(fps) {
  const n = Number(fps) || 0;
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, '');
}

/* ---------- progress UI ---------- */

function setBar(percent) {
  if (percent == null) {
    progressFill.classList.add('indeterminate');
    progressFill.style.width = '';
    progressPercent.textContent = '';
    progressBar.removeAttribute('aria-valuenow');
    return;
  }
  const value = Math.max(0, Math.min(100, percent));
  progressFill.classList.remove('indeterminate');
  progressFill.style.width = `${value}%`;
  progressPercent.textContent = `${Math.round(value)}%`;
  progressBar.setAttribute('aria-valuenow', String(Math.round(value)));
}

function setLabel(text) {
  progressLabel.textContent = text;
}

/** Mark every step before `active` as done, and `active` as in progress (null = all done). */
function setStep(active) {
  const activeIndex = STEPS.indexOf(active);
  for (const el of stepEls) {
    const index = STEPS.indexOf(el.dataset.step);
    const isActive = activeIndex !== -1 && index === activeIndex;
    const isDone = activeIndex === -1 ? true : index < activeIndex;
    el.classList.toggle('active', isActive);
    el.classList.toggle('done', isDone && !isActive);
    if (isActive) el.classList.remove('skipped');
  }
  if (activeIndex === -1) {
    for (const el of stepEls) el.classList.remove('skipped');
  }
}

function resetProgress() {
  errorPanel.hidden = true;
  resultPanel.hidden = true;
  progressPanel.hidden = false;
  setBar(null);
  setLabel('Starting…');
  for (const el of stepEls) el.classList.remove('active', 'done', 'skipped');
}

function handleEvent(event) {
  switch (event.type) {
    case 'lookup':
      setStep('lookup');
      setLabel('Looking up the post…');
      setBar(null);
      break;

    case 'tweet': {
      const handle = event.tweet?.screenName ? `@${event.tweet.screenName}` : 'the post';
      const count = event.tweet?.gifs?.length ?? 0;
      setStep('download');
      setLabel(
        count > 0
          ? `Found ${handle} — fetching the GIF’s video…`
          : `Found ${handle} — checking its media…`,
      );
      setBar(8);
      break;
    }

    case 'download-progress': {
      const { loaded, total } = event;
      setStep('download');
      if (total > 0) {
        setBar(8 + Math.min(1, loaded / total) * 20);
        setLabel(`Downloading video… ${humanBytes(loaded)} of ${humanBytes(total)}`);
      } else {
        setBar(null);
        setLabel(`Downloading video… ${humanBytes(loaded)}`);
      }
      break;
    }

    case 'download-done':
      setStep('download');
      setBar(28);
      setLabel(`Downloaded ${humanBytes(event.bytes)} of video.`);
      break;

    case 'converter-loading':
      setStep('convert');
      setBar(null);
      setLabel('Loading the video converter (first run fetches ~32 MB, then it’s cached)…');
      break;

    case 'convert-progress': {
      setStep('convert');
      const p = Math.max(0, Math.min(100, Math.round((Number(event.progress) || 0) * 100)));
      setBar(30 + (p / 100) * 55);
      setLabel(`Converting to GIF with ffmpeg… ${p}%`);
      break;
    }

    case 'optimize':
      setStep('optimize');
      setBar(88);
      setLabel('Shrinking the GIF with gifsicle…');
      break;

    case 'optimize-skipped': {
      setStep('optimize');
      const el = stepEls.find((step) => step.dataset.step === 'optimize');
      el?.classList.add('skipped');
      el?.classList.remove('active');
      setBar(95);
      setLabel('Optimizer unavailable — keeping the ffmpeg GIF.');
      break;
    }

    case 'done':
      setStep(null);
      setBar(100);
      setLabel(`Done in ${(event.result.elapsedMs / 1000).toFixed(1)} s.`);
      break;

    default:
      break;
  }
}

/* ---------- result / error UI ---------- */

function setStat(name, value, sub) {
  const valueEl = document.querySelector(`[data-stat="${name}"]`);
  const subEl = document.querySelector(`[data-sub="${name}"]`);
  if (valueEl) valueEl.textContent = value;
  if (subEl) subEl.textContent = sub ?? '';
}

function showResult(result) {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  const blob = new Blob([result.gifBytes], { type: 'image/gif' });
  objectUrl = URL.createObjectURL(blob);

  previewImg.src = objectUrl;
  previewImg.alt = `Preview of the GIF from @${result.tweet.screenName ?? 'X'}’s post`;

  downloadLink.href = objectUrl;
  downloadLink.download = result.filename;
  resultFilename.textContent = result.filename;

  const handle = result.tweet.screenName ? `@${result.tweet.screenName}` : 'the post';
  resultLink.href = result.tweet.url || '#';
  resultLink.textContent = result.tweet.authorName
    ? `${result.tweet.authorName} · ${handle}`
    : `View ${handle} on X`;
  const tweetText = (result.tweet.text || '').trim();
  resultText.textContent = tweetText;
  resultText.hidden = !tweetText;

  const savedPct =
    result.rawBytes > 0 ? Math.max(0, Math.round((1 - result.bytes / result.rawBytes) * 100)) : 0;
  const optimized = result.optimizer === 'gifsicle';

  setStat(
    'size',
    humanBytes(result.bytes),
    optimized
      ? `${savedPct}% smaller than raw ffmpeg output (${humanBytes(result.rawBytes)})`
      : `ffmpeg-only output (${humanBytes(result.rawBytes)})`,
  );
  setStat(
    'dims',
    `${result.width} × ${result.height}`,
    result.targetWidth < result.sourceWidth
      ? `downscaled from ${result.sourceWidth} × ${result.sourceHeight}`
      : `matches source ${result.sourceWidth} × ${result.sourceHeight}`,
  );
  setStat(
    'frames',
    `${result.frames} frame${result.frames === 1 ? '' : 's'}`,
    `${formatRate(result.targetFps)} fps${
      result.sourceDurationSec ? ` · ${result.sourceDurationSec.toFixed(1)} s` : ''
    }`,
  );
  setStat(
    'source',
    `${result.sourceWidth} × ${result.sourceHeight}`,
    `MP4 · ${humanBytes(result.sourceBytes)}${result.sourceFps ? ` · ${formatRate(result.sourceFps)} fps` : ''}`,
  );
  setStat(
    'time',
    `${(result.elapsedMs / 1000).toFixed(1)} s`,
    optimized ? 'ffmpeg.wasm + gifsicle.wasm' : 'ffmpeg.wasm only',
  );

  if (result.warning) {
    resultWarning.textContent = result.warning;
    resultWarning.hidden = false;
  } else {
    resultWarning.textContent = '';
    resultWarning.hidden = true;
  }

  progressPanel.hidden = true;
  errorPanel.hidden = true;
  resultPanel.hidden = false;
  resultPanel.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block: 'nearest',
  });
  resultPanel.focus({ preventScroll: true });
}

function showError(message, details) {
  errorMessageEl.textContent = message;
  if (details) {
    errorDetailsEl.textContent = String(details);
    errorDetailsEl.hidden = false;
  } else {
    errorDetailsEl.textContent = '';
    errorDetailsEl.hidden = true;
  }
  progressPanel.hidden = true;
  resultPanel.hidden = true;
  errorPanel.hidden = false;
  errorPanel.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block: 'nearest',
  });
}

/* ---------- run ---------- */

function setBusy(next) {
  busy = next;
  submitBtn.disabled = next;
  submitBtn.classList.toggle('busy', next);
  submitLabel.textContent = next ? 'Making GIF…' : 'Get GIF';
  exampleBtn.disabled = next;
}

function readOptions() {
  const data = new FormData(form);
  const indexRaw = String(data.get('index') ?? '').trim();
  return {
    width: Number(data.get('width')),
    fps: Number(data.get('fps')),
    colors: Number(data.get('colors')),
    index: indexRaw === '' ? 1 : Number(indexRaw),
  };
}

async function run(postUrl) {
  if (busy) return;

  const url = String(postUrl ?? urlInput.value).trim();
  if (!url) {
    showError('Paste a link to an X post first.', URL_HINT);
    urlInput.focus();
    return;
  }

  setBusy(true);
  resetProgress();
  try {
    const result = await generateGif(url, readOptions(), { onEvent: handleEvent });
    showResult(result);
  } catch (err) {
    console.warn('[xgif] failed:', err);
    if (isXgifError(err)) {
      showError(err.message, err.details);
    } else {
      showError(
        'Something went wrong while making the GIF. Please try again.',
        errorMessage(err),
      );
    }
  } finally {
    setBusy(false);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  run();
});

exampleBtn.addEventListener('click', () => {
  if (busy) return;
  urlInput.value = EXAMPLE_URL;
  form.requestSubmit();
});

window.addEventListener('pagehide', () => {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
});

// Allow sharing a prefilled link: index.html?url=https://x.com/…
const sharedUrl = new URLSearchParams(window.location.search).get('url');
if (sharedUrl) urlInput.value = sharedUrl;
