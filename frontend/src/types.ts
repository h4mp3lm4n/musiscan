export type EngineMode = 'standard' | 'pro';
export type PageStatus = 'pending' | 'processing' | 'done' | 'error';

export interface EngineInfo {
  id: EngineMode;
  name: string;
  short_label: string;
  description: string;
  supports_handwriting: boolean;
  available: boolean;
  status_message: string;
  recommended_for: string;
}

export interface SystemCapabilities {
  has_gpu: boolean;
  gpu_name: string | null;
  recommended_engine: EngineMode;
  engines: EngineInfo[];
}

export interface PageInfo {
  id: string;
  filename: string;
  order: number;
  status: PageStatus;
  engine_used: EngineMode | null;
  error_message: string | null;
  duration_sec: number | null;
  note_count: number;
  measure_count: number;
  has_musicxml: boolean;
  has_midi: boolean;
  width: number;
  height: number;
  created_at: string;
}

export interface ProjectInfo {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  pages: PageInfo[];
  has_merged_musicxml: boolean;
  has_merged_midi: boolean;
  total_measures: number;
  total_notes: number;
}
