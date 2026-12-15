// Runs the Kokoro voice model off the main thread.
import * as ort from 'onnxruntime-web/wasm';
import { phonemizeText } from './kokoro-text.js';
import vocab from './vocab.json';

const MAX_TOKENS = 510; // model limit incl. the two pad tokens
let session = null;
const voices = new Map();
let base = '';

const post = (m, t) => self.postMessage(m, t || []);

const CACHE = 'read-aloud-v1';
async function cached(url) {
  let c = null;
  try { c = await caches.open(CACHE); const hit = await c.match(url, { ignoreVary: true }); if (hit) return hit; } catch {}
  const res = await fetch(url);
  if (res.ok && c) c.put(url, res.clone()).catch(() => {});
  return res;
}

async function fetchWithProgress(url, onBytes) {
  const res = await cached(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  const reader = res.body.getReader();
  const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length; onBytes(value.length);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

async function loadModel({ baseUrl, parts, total }) {
  base = baseUrl;
  ort.env.wasm.wasmPaths = new URL('ort/', base).href;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  let got = 0;
  const bufs = [];
  for (const p of parts) {
    bufs.push(await fetchWithProgress(new URL(p, base).href, (b) => {
      got += b; post({ type: 'progress', got, total });
    }));
  }
  const model = new Uint8Array(bufs.reduce((a, b) => a + b.length, 0));
  let o = 0; for (const b of bufs) { model.set(b, o); o += b.length; }
  bufs.length = 0;
  post({ type: 'status', text: 'Starting the voice engine…' });
  session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  // warm up the phonemiser and the model so the first sentence is quick
  post({ type: 'status', text: 'Warming up the voice…' });
  await synth('Hello, this is a short warm up.', 'af_heart', 1).catch(() => {});
}

async function getVoice(name) {
  if (!voices.has(name)) {
    const res = await cached(new URL(`voices/${name}.bin`, base).href);
    if (!res.ok) throw new Error(`Could not load voice ${name}`);
    voices.set(name, new Float32Array(await res.arrayBuffer()));
  }
  return voices.get(name);
}

function tokenize(ph) {
  const ids = [];
  for (const ch of ph) { const id = vocab[ch]; if (id !== undefined) ids.push(id); }
  return ids;
}

// Split text that is too long for one pass at commas/semicolons, then at spaces.
function halves(text) {
  const mid = text.length / 2;
  let best = -1;
  for (const re of [/[,;:—–]\s/g, /\s/g]) {
    for (const m of text.matchAll(re)) {
      const i = m.index + m[0].length;
      if (best < 0 || Math.abs(i - mid) < Math.abs(best - mid)) best = i;
    }
    if (best > 0 && best < text.length) break;
  }
  if (best <= 0) best = Math.floor(mid);
  return [text.slice(0, best).trim(), text.slice(best).trim()].filter(Boolean);
}

async function synth(text, voice, speed) {
  const lang = voice[0] === 'b' ? 'b' : 'a';
  const ph = await phonemizeText(text, lang);
  const ids = tokenize(ph);
  if (ids.length > MAX_TOKENS - 2) {
    const out = [];
    for (const part of halves(text)) out.push(await synth(part, voice, speed));
    const len = out.reduce((a, b) => a + b.length, 0);
    const all = new Float32Array(len); let o = 0;
    for (const a of out) { all.set(a, o); o += a.length; }
    return all;
  }
  if (!ids.length) return new Float32Array(0);
  const v = await getVoice(voice);
  const row = Math.min(ids.length, 509);
  const style = v.slice(row * 256, row * 256 + 256);
  const feeds = {
    tokens: new ort.Tensor('int64', BigInt64Array.from([0, ...ids, 0].map(BigInt)), [1, ids.length + 2]),
    style: new ort.Tensor('float32', style, [1, 256]),
    speed: new ort.Tensor('float32', new Float32Array([speed]), [1]),
  };
  const res = await session.run(feeds);
  return trimSilence(res.audio.data);
}

// Trim long silent tails so sentences flow naturally.
function trimSilence(a) {
  let s = 0, e = a.length;
  const th = 0.003;
  while (s < e && Math.abs(a[s]) < th) s++;
  while (e > s && Math.abs(a[e - 1]) < th) e--;
  s = Math.max(0, s - 1200); e = Math.min(a.length, e + 2400);
  return a.slice(s, e);
}

let queue = Promise.resolve();
let epoch = 0;
self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'cancel') { epoch = m.epoch; return; }
  queue = queue.then(async () => {
    try {
      if (m.type === 'init') { await loadModel(m); post({ type: 'ready', threads: ort.env.wasm.numThreads }); }
      else if (m.type === 'gen') {
        if (m.epoch < epoch) return;
        const t0 = performance.now();
        const audio = await synth(m.text, m.voice, m.speed);
        post({ type: 'audio', id: m.id, audio, ms: performance.now() - t0 }, [audio.buffer]);
      }
    } catch (e) {
      post({ type: 'error', id: m.id, message: String(e && e.message || e) });
    }
  });
};
