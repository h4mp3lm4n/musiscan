/* Dedicated Web Worker for CrispEmbed SMT++ WASM OMR. */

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
      postStatus('Schritt 1/5: WASM-Engine laden…');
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
      postStatus('Schritt 2/5: SMT++ Modell laden (16 MB)…');
      ocrInstance = await CrispEmbedOCRWrapper.create({
        modelUrl: SMT_GGUF_URL,
        maxTokens: 1536,
        nThreads: 1,
        onProgress: (p) => {
          const pct = Math.max(0, Math.min(100, Math.round(p * 100)));
          if (pct < 82) {
            postStatus(`Schritt 2/5: SMT++ Modell laden (16 MB): ${pct} %`);
          } else {
            postStatus(`Schritt 3/5: WASM-Netzwerk initialisieren (${pct} %)…`);
          }
        },
      });
    }

    postStatus('Schritt 4/5: Notensymbole & Stimmen erkennen (Vision-Encoder & Decoder)…');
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
