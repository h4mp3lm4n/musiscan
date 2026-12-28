export type EngineMode = 'hybrid' | 'handwriting' | 'precision' | 'standard' | 'pro';
export type PageStatus = 'pending' | 'processing' | 'done' | 'error';
export type SourceType = 'scan' | 'import';
export type GroupByMode = 'none' | 'setlist' | 'favorites' | 'artist' | 'genre' | 'tag';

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

export interface LibraryTaxonomy {
  artists: string[];
  genres: string[];
  tags: string[];
}

export interface SetlistItemOverride {
  transposeSemitones?: number;
  bpm?: number;
  capo?: number;
}

export interface SetlistInfo {
  id: string;
  name: string;
  project_ids: string[];
  created_at: string;
  updated_at: string;
  item_overrides?: Record<string, SetlistItemOverride>;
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
  artist: string;
  genre: string;
  tags: string[];
  source_type: SourceType;
  created_at: string;
  updated_at: string;
  pages: PageInfo[];
  has_merged_musicxml: boolean;
  has_merged_midi: boolean;
  total_measures: number;
  total_notes: number;
  // Optional musical metadata
  favorite?: boolean;
  musical_key?: string;
  difficulty?: number; // 0 = unset, 1..5
  notes?: string;
  voice_label?: string;
}

export interface AnnotationLayer {
  id: number;
  name: string;
  visible: boolean;
}

export interface AnnotationStroke {
  id: string;
  layer?: number;
  viewScope?: 'scan' | 'score';
  pageIdx?: number;
  color: string;
  width: number;
  opacity: number;
  points: Array<[number, number]>; // normalized 0..1000
}

export interface AnnotationStamp {
  id: string;
  layer: number;
  viewScope?: 'scan' | 'score';
  pageIdx?: number;
  x: number; // normalized 0..1000
  y: number; // normalized 0..1000
  text: string;
  color: string;
  size?: number;
  scaleX?: number; // horizontal stretch factor (default 1)
  scaleY?: number; // vertical stretch factor (default 1)
  bold?: boolean;
  italic?: boolean;
  measure?: number; // optional anchored measure for cross-view display
}

export interface ScoreMeasureBox {
  pageIdx: number; // 0-based page index
  measure: number; // 1-based global measure number
  x0: number; // normalized 0..1
  y0: number;
  x1: number;
  y1: number;
}

export interface PageTransformMeta {
  cropMode: 'none' | 'rect' | 'quad';
  rect?: { x: number; y: number; w: number; h: number };
  quad?: Array<{ x: number; y: number }>;
  autoCropped?: boolean;
  updatedAt: string;
}

export interface ScoreJumpLink {
  id: string;
  fromPage: number; // 0-based page index
  targetPage: number; // 0-based page index
  x: number; // normalized 0..1000
  y: number; // normalized 0..1000
  label: string;
}

export interface ScoreBookmark {
  id: string;
  title: string;
  startPage: number; // 1-based page number
  endPage?: number;
}
