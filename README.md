# Read aloud

A small web app that reads PDFs and pasted text aloud in a natural, human-sounding voice.
The voice model runs entirely on your device (in the browser), so nothing you load is uploaded anywhere,
and after the first visit it works offline. Built to be added to an iPhone home screen.

## Using it

1. Open the site in Safari on your iPhone.
2. Tap **Share → Add to Home Screen** to install it as an app.
3. Tap **Open PDF** or **Paste text**, pick a voice and speed, and press play.

The first time you press play it downloads the voice (about 110 MB, once). The sentence being read is
highlighted, you can tap any sentence to jump there, and your place in each document is remembered.
The screen stays on while it is reading, and goes back to normal when you pause.

## How it works

- **Voice:** [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), 8-bit ONNX export from
  [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx), run with [onnxruntime-web](https://onnxruntime.ai/) (WebAssembly) in a Web Worker.
  The model is split into four parts in `public/model/` to stay under GitHub's file size limit.
- **Pronunciation:** [phonemizer](https://github.com/xenova/phonemizer.js) (eSpeak NG compiled to WebAssembly),
  with Kokoro's text normalisation adapted from [kokoro-js](https://github.com/hexgrad/kokoro).
- **PDFs:** [PDF.js](https://mozilla.github.io/pdf.js/), with paragraphs rebuilt and repeated headers, footers and page numbers removed.
- **Offline:** a service worker caches the app, model and voices.

## Develop

```sh
npm install
npm run dev      # local server
npm run build    # production build in dist/
```

Pushing to `main` deploys to GitHub Pages through `.github/workflows/pages.yml`.

## Licences

- Kokoro-82M model weights and voices: Apache-2.0.
- kokoro-js (text normalisation and sentence splitting adapted in `src/kokoro-text.js` and `src/splitter.js`): Apache-2.0.
- onnxruntime-web: MIT. PDF.js: Apache-2.0. phonemizer.js: Apache-2.0.
- eSpeak NG (bundled inside phonemizer.js): GPL-3.0. If you distribute this app, its source must stay available under GPL-compatible terms.
