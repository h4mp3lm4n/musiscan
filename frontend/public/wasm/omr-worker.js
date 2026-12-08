/* Dedicated Web Worker for CrispEmbed SMT++ WASM OMR.
 * Keeps the main UI thread 100% responsive (no freezing on mobile/desktop)
 * and allows clean worker termination/restart on any WASM error or retry.
 */

const SMT_GGUF_URL =
  'https://huggingface.co/cstr/smt-fp-grandstaff-GGUF/resolve/main/smt-fp-grandstaff-q8_0.gguf';

let ocrInstance = null;
let loaded = false;

self.onmessage = async (event) => {
  const { id, type, imageBlob } = event.data || {};
  if (type !== 'recognize') return;

  const postStatus = (message) => {
    self.postMessage({ id, type: 'status', message });
  };

  try {
    if (!loaded) {
      postStatus('Lade WASM-Laufzeit im Hintergrund…');
      self.CRISPEMBED_MODULE_OPTS = {
        locateFile: (file) => './' + file,
      };
      importScripts('./crispembed_ocr.js', './crispembed-ocr.js');
      loaded = true;
    }

    if (!ocrInstance) {
      if (typeof CrispEmbedOCRWrapper === 'undefined') {
        throw new Error('CrispEmbedOCRWrapper im Worker nicht verfügbar.');
      }
      postStatus('Lade SMT++ Notenmodell (16 MB, wird lokal gecacht)…');
      ocrInstance = await CrispEmbedOCRWrapper.create({
        modelUrl: SMT_GGUF_URL,
        maxTokens: 1536,
        nThreads: 1,
        onProgress: (p) => {
          const pct = Math.max(0, Math.min(100, Math.round(p * 100)));
          if (pct < 82) {
            postStatus(`Lade SMT++ Modell (16 MB): ${pct} %`);
          } else {
            postStatus(`Initialisiere WASM-Netzwerk (${pct} %)…`);
          }
        },
      });
    }

    postStatus('Analysiere Notenblatt im Hintergrund (Gerät bleibt bedienbar)…');
    const result = await ocrInstance.recognize(imageBlob, {
      maxWidth: 1400,
      maxHeight: 2000,
    });

    self.postMessage({
      id,
      type: 'result',
      text: result?.text || '',
      confidence: result?.confidence ?? 0,
    });
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      error: err && err.message ? err.message : String(err),
    });
  }
};
