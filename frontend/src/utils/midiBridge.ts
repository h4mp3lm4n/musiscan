/**
 * Platform-agnostic MIDI bridge.
 *
 * Uses the standard Web MIDI API on Android WebView / Chrome / Desktop today.
 * On iOS WKWebView (where Web MIDI is unavailable), a native Swift CoreMIDI
 * plugin in Tauri can later hook into the exact same port/send/subscribe interface
 * without touching any UI components.
 */

export interface MidiPortInfo {
  id: string;
  name: string;
  kind: 'input' | 'output';
}

export interface MidiEvent {
  status: number;
  data1: number;
  data2: number;
  type: 'noteon' | 'noteoff' | 'cc' | 'pc' | 'other';
  channel: number; // 1..16
}

export type MidiAction = 'next' | 'prev' | 'playPause';

export interface MidiBinding {
  type: 'cc' | 'pc' | 'noteon';
  data1: number;
  channel?: number;
}

export type MidiBindingsMap = Partial<Record<MidiAction, MidiBinding>>;

interface MinimalMidiPort {
  id: string;
  name?: string;
  manufacturer?: string;
}

interface MinimalMidiInput extends MinimalMidiPort {
  onmidimessage: ((ev: { data: Uint8Array }) => void) | null;
}

interface MinimalMidiOutput extends MinimalMidiPort {
  send: (data: number[]) => void;
}

interface MinimalMidiAccess {
  inputs: Map<string, MinimalMidiInput>;
  outputs: Map<string, MinimalMidiOutput>;
}

export const GM_PROGRAM_BY_INSTRUMENT: Record<string, number> = {
  acoustic_grand_piano: 0,
  electric_piano_1: 4,
  church_organ: 19,
  drawbar_organ: 16,
  reed_organ: 20,
  synth_drum: 118,
  accordion: 21,
  choir_aahs: 52,
  voice_oohs: 53,
  acoustic_guitar_nylon: 24,
  electric_guitar_clean: 27,
  acoustic_bass: 32,
  electric_bass_finger: 33,
  violin: 40,
  cello: 42,
  string_ensemble_1: 48,
  flute: 73,
  clarinet: 71,
  alto_sax: 65,
  trumpet: 56,
};

const MIDI_BINDINGS_KEY = 'musiscan_midi_bindings_v1';
let cachedAccess: MinimalMidiAccess | null = null;

export function isWebMidiSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof (navigator as unknown as { requestMIDIAccess?: unknown }).requestMIDIAccess === 'function'
  );
}

async function getMidiAccess(): Promise<MinimalMidiAccess | null> {
  if (!isWebMidiSupported()) return null;
  if (cachedAccess) return cachedAccess;
  try {
    const req = (
      navigator as unknown as {
        requestMIDIAccess: (opts?: { sysex?: boolean }) => Promise<MinimalMidiAccess>;
      }
    ).requestMIDIAccess;
    cachedAccess = await req.call(navigator, { sysex: false });
    return cachedAccess;
  } catch {
    return null;
  }
}

export async function requestMidiPorts(): Promise<{
  inputs: MidiPortInfo[];
  outputs: MidiPortInfo[];
  supported: boolean;
}> {
  const access = await getMidiAccess();
  if (!access) {
    return { inputs: [], outputs: [], supported: isWebMidiSupported() };
  }
  const inputs: MidiPortInfo[] = [];
  access.inputs.forEach((port) => {
    inputs.push({
      id: port.id,
      name: port.name || port.manufacturer || `MIDI-In ${inputs.length + 1}`,
      kind: 'input',
    });
  });
  const outputs: MidiPortInfo[] = [];
  access.outputs.forEach((port) => {
    outputs.push({
      id: port.id,
      name: port.name || port.manufacturer || `MIDI-Out ${outputs.length + 1}`,
      kind: 'output',
    });
  });
  return { inputs, outputs, supported: true };
}

function parseMidiBytes(data: Uint8Array): MidiEvent | null {
  if (!data || data.length === 0) return null;
  const status = data[0];
  if (status >= 0xf0) return null; // ignore realtime clock / sysex noise
  const msgType = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  const data1 = data.length > 1 ? data[1] : 0;
  const data2 = data.length > 2 ? data[2] : 0;

  let type: MidiEvent['type'] = 'other';
  if (msgType === 0x90) {
    type = data2 > 0 ? 'noteon' : 'noteoff';
  } else if (msgType === 0x80) {
    type = 'noteoff';
  } else if (msgType === 0xb0) {
    type = 'cc';
  } else if (msgType === 0xc0) {
    type = 'pc';
  }

  return { status, data1, data2, type, channel };
}

export function subscribeMidiInput(
  inputId: string,
  onEvent: (ev: MidiEvent) => void
): () => void {
  if (!inputId || !cachedAccess) return () => {};
  const port = cachedAccess.inputs.get(inputId);
  if (!port) return () => {};

  const prevHandler = port.onmidimessage;
  port.onmidimessage = (msg) => {
    const parsed = parseMidiBytes(msg.data);
    if (parsed) onEvent(parsed);
  };

  return () => {
    if (port.onmidimessage) {
      port.onmidimessage = prevHandler ?? null;
    }
  };
}

export function sendMidiProgramChange(outputId: string, channel: number, program: number): void {
  if (!outputId || !cachedAccess) return;
  const port = cachedAccess.outputs.get(outputId);
  if (!port) return;
  const ch = Math.max(0, Math.min(15, (channel | 0) - 1));
  const prog = Math.max(0, Math.min(127, program | 0));
  try {
    port.send([0xc0 | ch, prog]);
  } catch {
    // ignore disconnected output
  }
}

export function sendMidiVolume(outputId: string, channel: number, volume01: number): void {
  if (!outputId || !cachedAccess) return;
  const port = cachedAccess.outputs.get(outputId);
  if (!port) return;
  const ch = Math.max(0, Math.min(15, (channel | 0) - 1));
  const val = Math.max(0, Math.min(127, Math.round(volume01 * 127)));
  try {
    port.send([0xb0 | ch, 7, val]);
  } catch {
    // ignore
  }
}

export function sendMidiNoteOn(
  outputId: string,
  channel: number,
  midiNote: number,
  velocity: number
): void {
  if (!outputId || !cachedAccess) return;
  const port = cachedAccess.outputs.get(outputId);
  if (!port) return;
  const ch = Math.max(0, Math.min(15, (channel | 0) - 1));
  const note = Math.max(0, Math.min(127, midiNote | 0));
  const vel = Math.max(1, Math.min(127, velocity | 0));
  try {
    port.send([0x90 | ch, note, vel]);
  } catch {
    // ignore
  }
}

export function sendMidiNoteOff(outputId: string, channel: number, midiNote: number): void {
  if (!outputId || !cachedAccess) return;
  const port = cachedAccess.outputs.get(outputId);
  if (!port) return;
  const ch = Math.max(0, Math.min(15, (channel | 0) - 1));
  const note = Math.max(0, Math.min(127, midiNote | 0));
  try {
    port.send([0x80 | ch, note, 0]);
  } catch {
    // ignore
  }
}

export function sendMidiAllNotesOff(outputId: string): void {
  if (!outputId || !cachedAccess) return;
  const port = cachedAccess.outputs.get(outputId);
  if (!port) return;
  for (let ch = 0; ch < 16; ch++) {
    try {
      port.send([0xb0 | ch, 123, 0]);
    } catch {
      break;
    }
  }
}

export function loadMidiBindings(): MidiBindingsMap {
  try {
    const raw = localStorage.getItem(MIDI_BINDINGS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as MidiBindingsMap;
  } catch {
    return {};
  }
}

const MIDI_PORTS_KEY = 'musiscan_midi_ports_v1';

export function loadMidiPortSelection(): { inId: string; outId: string } {
  try {
    const raw = localStorage.getItem(MIDI_PORTS_KEY);
    if (!raw) return { inId: '', outId: '' };
    const parsed = JSON.parse(raw) as { inId?: string; outId?: string };
    return {
      inId: typeof parsed.inId === 'string' ? parsed.inId : '',
      outId: typeof parsed.outId === 'string' ? parsed.outId : '',
    };
  } catch {
    return { inId: '', outId: '' };
  }
}

export function saveMidiPortSelection(inId: string, outId: string): void {
  try {
    localStorage.setItem(MIDI_PORTS_KEY, JSON.stringify({ inId, outId }));
    window.dispatchEvent(new CustomEvent('musiscan-midi-config'));
  } catch {
    // ignore
  }
}

export function saveMidiBindings(map: MidiBindingsMap): void {
  try {
    localStorage.setItem(MIDI_BINDINGS_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent('musiscan-midi-config'));
  } catch {
    // ignore
  }
}

export function matchesMidiBinding(ev: MidiEvent, binding?: MidiBinding): boolean {
  if (!binding) return false;
  if (ev.type !== binding.type || ev.data1 !== binding.data1) return false;
  if (binding.channel && ev.channel !== binding.channel) return false;
  if (ev.type === 'cc') return ev.data2 >= 64;
  if (ev.type === 'noteon') return ev.data2 > 0;
  return true;
}

export function formatMidiBinding(binding?: MidiBinding): string {
  if (!binding) return '—';
  const chSuffix = binding.channel ? ` (K${binding.channel})` : '';
  if (binding.type === 'cc') return `CC ${binding.data1}${chSuffix}`;
  if (binding.type === 'pc') return `PC ${binding.data1}${chSuffix}`;
  return `Note ${binding.data1}${chSuffix}`;
}
