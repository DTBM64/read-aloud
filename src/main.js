import { SentenceSplitter } from './splitter.js';
import { keepAwake } from './awake.js';
import * as store from './store.js';

const $ = (id) => document.getElementById(id);
const ls = {
  get: (k) => { try { return ls.get(k); } catch { return null; } },
  set: (k, v) => { try { ls.set(k, v); } catch {} },
};
const BASE = new URL('./', location.href).href;
const MODEL = {
  parts: ['model/kokoro.onnx.part0', 'model/kokoro.onnx.part1', 'model/kokoro.onnx.part2', 'model/kokoro.onnx.part3'],
  total: 92361271,
};
const VOICES = [
  ['af_heart', 'Heart (US, female)'], ['af_bella', 'Bella (US, female)'], ['af_nicole', 'Nicole (US, female, soft)'],
  ['af_aoede', 'Aoede (US, female)'], ['af_kore', 'Kore (US, female)'], ['af_sarah', 'Sarah (US, female)'],
  ['af_nova', 'Nova (US, female)'], ['am_michael', 'Michael (US, male)'], ['am_fenrir', 'Fenrir (US, male)'],
  ['am_puck', 'Puck (US, male)'], ['bf_emma', 'Emma (UK, female)'], ['bf_isabella', 'Isabella (UK, female)'],
  ['bm_george', 'George (UK, male)'], ['bm_fable', 'Fable (UK, male)'], ['bm_lewis', 'Lewis (UK, male)'],
];
const SPEEDS = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.5];
const LOOKAHEAD = 6;
const REFILL_SECS = 12;

const SAMPLE = `Welcome. This page reads your text aloud in a natural voice, and everything happens on your phone, so nothing you load is uploaded anywhere.

To start, tap Open PDF or Paste text at the top. Then press the big play button. The sentence being read is highlighted, and you can tap any sentence to jump straight to it.

Pick a different voice or speed at the bottom. Heart and Bella are the most natural American voices, and Emma is a good British one. Your place in each document is remembered, so you can come back later and carry on.`;

const settings = {
  voice: ls.get('vr.voice') || 'af_heart',
  speed: Number(ls.get('vr.speed')) || 1,
};
let doc = null; // { id, title, text, pos }
let sentences = []; // { text, el, para }
let pos = 0;
let playing = false;
let source = null, playToken = 0; // source: index of the sentence loaded in the player
const audio = new Map(); // index -> Float32Array
const pending = new Set();
let epoch = 0, jobId = 0;
const jobs = new Map(); // jobId -> index
let worker = null, ready = false, loading = null;
let genStats = { audioSec: 0, ms: 0 };
let engineInfo = '';
let starved = false;
let reloadWhenPaused = false;

/* ---------- document ---------- */

function splitSentences(text) {
  const s = new SentenceSplitter();
  s.push(text);
  return [...s];
}

function openDoc(d) {
  stop();
  doc = d;
  $('docTitle').textContent = d.title;
  const reader = $('reader');
  reader.textContent = '';
  sentences = [];
  const paras = d.text.split(/\n\s*\n/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  paras.forEach((p, pi) => {
    const el = document.createElement('p');
    for (const t of splitSentences(p)) {
      const span = document.createElement('span');
      span.textContent = t;
      span.dataset.i = sentences.length;
      el.append(span, ' ');
      sentences.push({ text: t, el: span, para: pi });
    }
    reader.append(el);
  });
  clearAudio();
  setPos(Math.min(d.pos || 0, Math.max(0, sentences.length - 1)), true);
  store.setCurrent(d.id);
}

function setPos(i, scroll) {
  sentences[pos]?.el.classList.remove('now');
  pos = Math.max(0, Math.min(i, sentences.length - 1));
  const s = sentences[pos];
  if (s) {
    s.el.classList.add('now');
    if (scroll) s.el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  $('posBar').style.width = sentences.length ? `${((pos + 1) / sentences.length) * 100}%` : '0';
  if (doc) { doc.pos = pos; store.savePos(doc.id, pos, sentences.length); }
}

/* ---------- engine ---------- */

function loadEngine() {
  if (loading) return loading;
  $('loadWrap').hidden = false;
  status('Downloading the voice model. This only happens once.');
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  loading = new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        const pct = (m.got / m.total) * 100;
        $('loadBar').style.width = `${pct}%`;
        $('loadText').textContent = `Loading voice ${Math.round(m.got / 1e6)} of ${Math.round(m.total / 1e6)} MB`;
      } else if (m.type === 'status') {
        $('loadText').textContent = m.text;
      } else if (m.type === 'ready') {
        ready = true;
        engineInfo = m.threads > 1 ? `${m.threads} cores` : '1 core';
        $('loadWrap').hidden = true;
        ls.set('vr.loaded', '1');
        resolve();
        fill();
      } else if (m.type === 'audio') {
        onAudio(m);
      } else if (m.type === 'error') {
        if (!ready) { reject(new Error(m.message)); return; }
        const i = jobs.get(m.id);
        jobs.delete(m.id); pending.delete(i);
        status(`Could not read sentence ${i + 1}: ${m.message}`);
      }
    };
    worker.onerror = (e) => reject(new Error(e.message || 'The voice engine failed to start.'));
    worker.postMessage({ type: 'init', baseUrl: BASE, ...MODEL });
  });
  loading.catch((e) => {
    $('loadText').textContent = `Could not load the voice: ${e.message}`;
    status('Something went wrong loading the voice. Reload the page to try again.');
    loading = null; setPlaying(false);
  });
  return loading;
}

function request(i) {
  if (i >= sentences.length || audio.has(i) || pending.has(i)) return;
  const id = ++jobId;
  jobs.set(id, i); pending.add(i);
  worker.postMessage({ type: 'gen', id, epoch, text: sentences[i].text, voice: settings.voice, speed: settings.speed });
}

function fill() {
  if (!ready) return;
  for (let k = 0; k <= LOOKAHEAD; k++) request(pos + k);
}

function onAudio(m) {
  const i = jobs.get(m.id);
  jobs.delete(m.id);
  if (i === undefined) return; // cancelled
  pending.delete(i);
  audio.set(i, m.audio);
  genStats.audioSec += m.audio.length / 24000; genStats.ms += m.ms;
  if (playing && source === null && ready) {
    // If the voice is generated slower than it is spoken, wait for a few
    // seconds of buffer after running dry, so pauses don't repeat every sentence.
    let have = 0, secs = 0;
    while (audio.has(pos + have)) { secs += audio.get(pos + have).length / 24000; have++; }
    const rtf = genStats.ms ? genStats.audioSec / (genStats.ms / 1000) : 0;
    const enough = !starved || rtf >= 1.1 || secs >= REFILL_SECS || pos + have >= sentences.length;
    if (audio.has(pos) && enough) { starved = false; playCurrent(); }
  }
}

function clearAudio() {
  epoch++;
  worker?.postMessage({ type: 'cancel', epoch });
  audio.clear(); pending.clear(); jobs.clear();
}

/* ---------- playback ---------- */

function status(t) { $('status').textContent = t; }

function setPlaying(p) {
  playing = p;
  // SVG elements have no .hidden property, so toggle the attribute itself
  $('icPlay').toggleAttribute('hidden', p);
  $('icPause').toggleAttribute('hidden', !p);
  $('play').setAttribute('aria-label', p ? 'Pause' : 'Play');
  keepAwake(p);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = p ? 'playing' : 'paused';
}

// Sentences play through one <audio> element rather than Web Audio: on iPhone
// that plays even with the silent switch on, and shows on the lock screen.
const player = new Audio();
player.preload = 'auto';
let playerUrl = null;
let unlocked = false;
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}

function wav(samples, leadSec) {
  const lead = Math.round(leadSec * 24000);
  const n = lead + samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 24000, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + (lead + i) * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function setSrc(blob) {
  if (playerUrl) URL.revokeObjectURL(playerUrl);
  playerUrl = URL.createObjectURL(blob);
  player.src = playerUrl;
}

// iPhone only lets audio start from a tap; play a moment of silence during
// the tap so later sentences may start on their own.
function unlock() {
  if (unlocked) return;
  unlocked = true;
  setSrc(wav(new Float32Array(2400), 0));
  player.play().catch(() => { unlocked = false; });
}

function stopSource() {
  playToken++;
  source = null;
  player.pause();
}

function stop() { stopSource(); setPlaying(false); }

player.addEventListener('ended', () => {
  if (source === null || !playing) return;
  source = null;
  setPos(pos + 1, true);
  if (pos < sentences.length && !audio.has(pos)) starved = true; // generation fell behind
  playCurrent();
});

function playCurrent() {
  stopSource();
  if (!playing) return;
  if (pos >= sentences.length) { setPlaying(false); status('Finished.'); return; }
  fill();
  const data = audio.get(pos);
  if (!data) {
    status('Preparing…'); return;
  }
  for (const k of audio.keys()) if (k < pos - 1 || k > pos + LOOKAHEAD + 1) audio.delete(k);
  // the pause before a sentence is baked into the audio so it never depends on timers
  const first = pos === 0 || !sentences[pos - 1];
  const newPara = !first && sentences[pos - 1].para !== sentences[pos].para;
  setSrc(wav(data, first ? 0 : newPara ? 0.45 : 0.12));
  source = pos;
  const token = playToken;
  player.play().catch((e) => {
    if (token !== playToken) return;
    setPlaying(false); source = null;
    status(`Tap play again to start the sound (${e.name}).`);
  });
  const rtf = genStats.ms ? genStats.audioSec / (genStats.ms / 1000) : 0;
  status(`Sentence ${pos + 1} of ${sentences.length}${rtf ? ` · voice runs at ${rtf.toFixed(1)}× real time, ${engineInfo}` : ''}`);
}

async function play() {
  if (!sentences.length) return;
  if (source !== null && source === pos && player.src && player.paused && player.currentTime > 0 && !player.ended) {
    setPlaying(true); // resume mid-sentence
    player.play().catch(() => {});
    return;
  }
  unlock();
  starved = false;
  setPlaying(true);
  if (!ready) {
    try { await loadEngine(); } catch { return; }
    if (!playing) return;
  }
  if (pos >= sentences.length - 1 && !audio.has(pos) && doc && doc.pos >= sentences.length - 1) setPos(0, true);
  playCurrent();
}

function pause() {
  setPlaying(false);
  if (reloadWhenPaused) { reloadWhenPaused = false; status('Switching to the faster engine…'); setTimeout(() => location.reload(), 1000); return; }
  player.pause();
  status(`Paused at sentence ${pos + 1} of ${sentences.length}`);
}

function jump(i) {
  stopSource();
  starved = false;
  setPos(i, true);
  if (playing) playCurrent(); else if (ready) fill();
}

/* ---------- loading files ---------- */

async function openFile(file) {
  const title = file.name.replace(/\.[^.]+$/, '');
  try {
    let text;
    if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) {
      status('Reading the PDF…');
      const { pdfToText } = await import('./pdf.js');
      text = await pdfToText(new Uint8Array(await file.arrayBuffer()), (p, n) => status(`Reading the PDF, page ${p} of ${n}…`));
    } else {
      text = await file.text();
    }
    if (!text.trim()) { status('That file has no text I can read. Scanned PDFs (pictures of pages) are not supported yet.'); return; }
    const d = await store.add(title, text);
    openDoc(d);
    status(`Opened "${title}". Press play to start.`);
  } catch (e) {
    status(`Could not open that file: ${e.message}`);
  }
}

/* ---------- UI wiring ---------- */

{
  $('voice').innerHTML = VOICES.map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
  $('voice').value = settings.voice;
  $('speed').innerHTML = SPEEDS.map((s) => `<option value="${s}">${s}×</option>`).join('');
  $('speed').value = String(settings.speed);

  const changed = () => {
    settings.voice = $('voice').value;
    settings.speed = Number($('speed').value);
    ls.set('vr.voice', settings.voice);
    ls.set('vr.speed', settings.speed);
    const cur = audio.get(pos);
    clearAudio();
    if (cur && source !== null) audio.set(pos, cur); // keep the sentence that is playing
    fill();
  };
  $('voice').onchange = changed;
  $('speed').onchange = changed;

  $('play').onclick = () => (playing ? pause() : play());
  $('prev').onclick = () => jump(pos - 1);
  $('next').onclick = () => jump(pos + 1);
  $('reader').onclick = (e) => {
    const i = e.target.closest('span[data-i]')?.dataset.i;
    if (i !== undefined) { jump(Number(i)); if (!playing) play(); }
  };
  $('file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f); };

  $('pasteBtn').onclick = () => { $('pasteText').value = ''; $('pasteTitle').value = ''; $('pasteDlg').showModal(); };
  $('pasteForm').onsubmit = async (e) => {
    const ok = e.submitter?.value === 'ok';
    const text = $('pasteText').value;
    if (ok && text.trim()) {
      const title = $('pasteTitle').value.trim() || text.trim().split(/\s+/).slice(0, 6).join(' ');
      openDoc(await store.add(title, text));
      status('Press play to start.');
    }
  };

  $('libBtn').onclick = async () => {
    const list = await store.list();
    const ul = $('libList');
    ul.textContent = '';
    if (!list.length) { const li = document.createElement('li'); li.textContent = 'Nothing saved yet.'; ul.append(li); }
    for (const d of list) {
      const li = document.createElement('li');
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'lib-open';
      const t = document.createElement('strong'); t.textContent = d.title;
      const sub = document.createElement('small'); sub.textContent = `${d.words.toLocaleString()} words · ${d.pct}% read`;
      open.append(t, sub);
      open.onclick = async () => { $('libDlg').close(); openDoc(await store.get(d.id)); };
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'ghost'; del.textContent = 'Remove';
      del.onclick = async () => { await store.remove(d.id); li.remove(); };
      li.append(open, del);
      ul.append(li);
    }
    $('libDlg').showModal();
  };

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input,textarea,select,dialog')) return;
    if (e.key === ' ') { e.preventDefault(); playing ? pause() : play(); }
    if (e.key === 'ArrowRight') jump(pos + 1);
    if (e.key === 'ArrowLeft') jump(pos - 1);
  });

  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('play', play);
      navigator.mediaSession.setActionHandler('pause', pause);
      navigator.mediaSession.setActionHandler('nexttrack', () => jump(pos + 1));
      navigator.mediaSession.setActionHandler('previoustrack', () => jump(pos - 1));
    } catch {}
  }

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
    // The first visit isn't served by the service worker yet, so it can't use
    // every processor core. Reload once when it takes over (before any playback).
    if (!self.crossOriginIsolated) {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        let done = false;
        try { done = sessionStorage.getItem('vr.coi') === '1'; sessionStorage.setItem('vr.coi', '1'); } catch {}
        if (done) return;
        if (!playing) location.reload();
        else reloadWhenPaused = true; // don't interrupt reading; switch at the next pause
      });
      if (navigator.serviceWorker.controller) {
        let done = false;
        try { done = sessionStorage.getItem('vr.coi2') === '1'; sessionStorage.setItem('vr.coi2', '1'); } catch {}
        // controlled by an older worker without the headers: reload once it updates
        if (!done) navigator.serviceWorker.ready.then((r) => r.update()).catch(() => {});
      }
    }
    navigator.storage?.persist?.().catch(() => {});
  }

  (async () => {
    const cur = await store.current();
    openDoc(cur || (await store.add('Welcome', SAMPLE)));
    if (ls.get('vr.loaded')) loadEngine().catch(() => {});
  })();
}
