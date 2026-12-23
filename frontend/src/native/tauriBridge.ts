import type { EngineMode, SystemCapabilities } from '../types';

export interface CvSystemBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  is_grandstaff: boolean;
}

export interface OmrCvProgress {
  percent: number;
  step: string;
  stage?: 'preprocess' | 'segnet' | 'systems' | 'decode' | 'musicxml' | 'done' | string;
  preview_data_url?: string;
  systems?: CvSystemBox[];
  active_system?: number;
  completed_systems?: number;
  symbols_found?: number;
  pageIndex?: number;
  pageTotal?: number;
  pageFilename?: string;
}

interface NativeCapabilitiesResponse {
  platform: string;
  recommended_engine: string;
  engines: Array<{
    id: string;
    name: string;
    short_label: string;
    description: string;
    available: boolean;
    recommended_for: string;
    status_message?: string;
  }>;
}

interface NativeRecognizeResponse {
  musicxml: string;
  engine_used: string;
  shadow_normalized: boolean;
  measure_boxes?: Array<{ measure: number; x0: number; y0: number; x1: number; y1: number }>;
  model_variant?: string;
}

export function isTauriNative(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Bild konnte nicht gelesen werden.'));
    reader.readAsDataURL(blob);
  });
}

export async function getTauriCapabilities(): Promise<SystemCapabilities | null> {
  if (!isTauriNative()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<NativeCapabilitiesResponse>('get_native_capabilities');
    const engines = res.engines
      .filter((e) => e.available)
      .map((e) => ({
        id: (e.id === 'handwriting'
          ? 'handwriting'
          : e.id === 'precision'
            ? 'precision'
            : 'hybrid') as EngineMode,
        name: e.name,
        short_label: e.short_label,
        description: e.description,
        supports_handwriting: e.id !== 'precision',
        available: e.available,
        status_message: e.status_message || `Nativ bereit (${res.platform})`,
        recommended_for: e.recommended_for,
      }));

    if (engines.length === 0) return null;
    return {
      has_gpu: false,
      gpu_name: `Nativ (${res.platform})`,
      recommended_engine: engines[0].id,
      engines,
    };
  } catch {
    return null;
  }
}

export interface NativeModelStatus {
  standard_installed: boolean;
  standard_size_mb: number;
  handwriting_v7_installed: boolean;
  handwriting_v7_size_mb: number;
  segnet_hw_v2_installed: boolean;
  models_dir: string;
  hw_v7_release_url: string;
}

export async function getTauriModelStatus(): Promise<NativeModelStatus | null> {
  if (!isTauriNative()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<NativeModelStatus>('get_native_model_status');
  } catch {
    return null;
  }
}

export async function downloadTauriModels(
  mode: 'standard' | 'handwriting',
  onProgress?: (ev: OmrCvProgress) => void
): Promise<NativeModelStatus> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<OmrCvProgress>('omr-progress', (ev) => {
    onProgress?.(ev.payload);
  });
  try {
    return await invoke<NativeModelStatus>('download_native_models', { mode });
  } finally {
    unlisten();
  }
}

export async function recognizeViaTauriNative(
  imageBlob: Blob,
  engine: EngineMode,
  onStatus?: (msg: string) => void,
  onProgress?: (ev: OmrCvProgress) => void
): Promise<{
  musicxml: string;
  engineUsed: EngineMode;
  measureBoxes?: Array<{ measure: number; x0: number; y0: number; x1: number; y1: number }>;
  modelVariant?: string;
}> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');

  const unlisten = await listen<OmrCvProgress>('omr-progress', (ev) => {
    const payload = ev.payload;
    onProgress?.(payload);
    onStatus?.(`${payload.step} (${payload.percent} %)`);
  });

  try {
    const imageBase64 = await blobToBase64(imageBlob);
    const res = await invoke<NativeRecognizeResponse>('recognize_native_image', {
      imageBase64,
      engine,
    });
    return {
      musicxml: res.musicxml,
      engineUsed: (res.engine_used === 'handwriting'
        ? 'handwriting'
        : res.engine_used === 'precision'
          ? 'precision'
          : 'hybrid') as EngineMode,
      measureBoxes: Array.isArray(res.measure_boxes) ? res.measure_boxes : [],
      modelVariant: res.model_variant,
    };
  } finally {
    unlisten();
  }
}
