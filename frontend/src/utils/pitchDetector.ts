/**
 * Real-time microphone YIN pitch detector (browser WebAudio + iOS WKWebView compatible).
 */

export interface PitchReading {
  freq: number;
  midi: number;
  noteName: string;
  cents: number;
  clarity: number;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'B', 'H'];

export function detectPitchYin(
  buf: Float32Array,
  sampleRate: number,
  a4Hz = 442
): PitchReading | null {
  const n = buf.length;
  let rmsSq = 0;
  for (let i = 0; i < n; i++) rmsSq += buf[i] * buf[i];
  const rms = Math.sqrt(rmsSq / n);
  if (rms < 0.012) return null;

  const half = Math.floor(n / 2);
  const minTau = Math.max(8, Math.floor(sampleRate / 1200));
  const maxTau = Math.min(half - 2, Math.ceil(sampleRate / 65));
  if (maxTau <= minTau + 4) return null;

  const diff = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let s = 0;
    for (let i = 0; i < half; i++) {
      const d = buf[i] - buf[i + tau];
      s += d * d;
    }
    diff[tau] = s;
  }

  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += diff[tau];
    cmndf[tau] = running > 1e-9 ? (diff[tau] * tau) / running : 1;
  }

  const threshold = 0.15;
  let tauEst = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) tau++;
      tauEst = tau;
      break;
    }
  }
  if (tauEst < 0) return null;

  // Parabolic interpolation around tauEst
  let betterTau = tauEst;
  if (tauEst > 1 && tauEst < maxTau) {
    const s0 = cmndf[tauEst - 1];
    const s1 = cmndf[tauEst];
    const s2 = cmndf[tauEst + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-9) {
      betterTau = tauEst + Math.max(-0.5, Math.min(0.5, (s2 - s0) / denom));
    }
  }

  const freq = sampleRate / betterTau;
  if (!Number.isFinite(freq) || freq < 60 || freq > 1300) return null;

  const exactMidi = 69 + 12 * Math.log2(freq / a4Hz);
  const midi = Math.round(exactMidi);
  const cents = Math.round((exactMidi - midi) * 100);
  const oct = Math.floor(midi / 12) - 1;
  const noteName = `${NOTE_NAMES[((midi % 12) + 12) % 12]}${oct}`;
  const clarity = Math.max(0, Math.min(1, 1 - cmndf[tauEst]));

  return { freq, midi, noteName, cents, clarity };
}

export async function startMicPitchTracker(
  a4HzRef: { current: number },
  onReading: (reading: PitchReading | null) => void,
  onError: (msg: string) => void,
  onLevel?: (level: number) => void
): Promise<() => void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    onError('Mikrofon-Zugriff wird in dieser Umgebung/WebView nicht unterstützt.');
    return () => {};
  }

  let stopped = false;
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let rafId = 0;

  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
    }
    if (stopped) {
      stream.getTracks().forEach((t) => t.stop());
      return () => {};
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AudioCtx();
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    src.connect(analyser);

    const buf = new Float32Array(analyser.fftSize);
    let lastEmit = 0;
    const loop = (now: number) => {
      if (stopped) return;
      if (now - lastEmit >= 55) {
        lastEmit = now;
        analyser.getFloatTimeDomainData(buf);
        if (onLevel) {
          let sumSq = 0;
          for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
          const rms = Math.sqrt(sumSq / buf.length);
          onLevel(Math.min(1, rms * 10));
        }
        const reading = detectPitchYin(buf, ctx?.sampleRate || 44100, a4HzRef.current);
        onReading(reading);
      }
      rafId = window.requestAnimationFrame(loop);
    };
    rafId = window.requestAnimationFrame(loop);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    onError(
      msg
        ? `Mikrofon konnte nicht gestartet werden (${msg}). Bitte Android-App-Berechtigung prüfen.`
        : 'Mikrofon konnte nicht gestartet werden (Berechtigung prüfen).'
    );
  }

  return () => {
    stopped = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    stream?.getTracks().forEach((t) => t.stop());
    void ctx?.close().catch(() => {});
  };
}
