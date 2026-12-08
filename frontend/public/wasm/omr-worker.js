/* Dedicated Web Worker for Browser OMR.
 * Terminated cleanly after each page so retries & re-scans never hit WASM heap/assertion issues.
 */

const SMT_GGUF_URL =
  'https://huggingface.co/cstr/smt-fp-grandstaff-GGUF/resolve/main/smt-fp-grandstaff-q8_0.gguf';

self.onmessage = async (event) => {
  const { id, type, imageBlob } = event.data || {};
  if (type !== 'recognize') return;

  const postStatus = (message) => {
    self.postMessage({ id, type: 'status', message });
  };

  try {
    postStatus('Schritt 1/4: Notenerkennung wird vorbereitet…');
    self.CRISPEMBED_MODULE_OPTS = {
      locateFile: (file) => './' + file,
    };
    importScripts('./crispembed_ocr.js', './crispembed-ocr.js');

    if (typeof CrispEmbedOCRWrapper === 'undefined') {
      throw new Error('Notenerkennung konnte im Browser nicht geladen werden.');
    }

    const ocr = await CrispEmbedOCRWrapper.create({
      modelUrl: SMT_GGUF_URL,
      maxTokens: 1200,
      nThreads: 1,
      onProgress: (p) => {
        const pct = Math.max(0, Math.min(100, Math.round(p * 100)));
        if (pct < 82) {
          postStatus(`Schritt 1/4: Erkennung wird geladen (${pct} %)…`);
        } else {
          postStatus('Schritt 2/4: Notenblatt wird vorbereitet…');
        }
      },
    });

    postStatus('Schritt 3/4: Noten, Takte & Tonhöhen werden ausgelesen…');
    const result = await ocr.recognize(imageBlob, {
      maxWidth: 1100,
      maxHeight: 1500,
    });

    try {
      ocr.dispose();
    } catch (_) {
      // ignore
    }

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
