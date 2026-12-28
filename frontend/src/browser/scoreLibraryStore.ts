import type {
  AnnotationLayer,
  AnnotationStamp,
  AnnotationStroke,
  PageTransformMeta,
  ProjectInfo,
  ScoreBookmark,
  ScoreJumpLink,
  ScoreMeasureBox,
  SetlistInfo,
  SetlistItemOverride,
} from '../types';

const SETLISTS_KEY = 'musiscan_setlists_v1';
const EXTRAS_KEY = 'musiscan_library_meta_v1';
const ANNOTATIONS_KEY = 'musiscan_annotations_v1';
const STAMPS_KEY = 'musiscan_stamps_v1';
const LINKS_KEY = 'musiscan_links_v1';
const BOOKMARKS_KEY = 'musiscan_bookmarks_v1';
const LAYERS_KEY = 'musiscan_annotation_layers_v1';
const MEASURE_BOXES_KEY = 'musiscan_measure_boxes_v1';
const PAGE_TRANSFORMS_KEY = 'musiscan_page_transforms_v1';

export const MAX_ANNOTATION_LAYERS = 6;

export const DEFAULT_ANNOTATION_LAYERS: AnnotationLayer[] = [
  { id: 1, name: 'Ebene 1', visible: true },
  { id: 2, name: 'Ebene 2', visible: true },
];

export interface ProjectLibraryMeta {
  favorite?: boolean;
  musical_key?: string;
  difficulty?: number;
  notes?: string;
  voice_label?: string;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, val: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage quota errors
  }
}

export const scoreLibraryStore = {
  // ---- Project musical metadata (Favorite, Key, Difficulty, Notes) ----
  getAllMeta(): Record<string, ProjectLibraryMeta> {
    return readJson<Record<string, ProjectLibraryMeta>>(EXTRAS_KEY, {});
  },

  enrichProjects(projects: ProjectInfo[]): ProjectInfo[] {
    const all = this.getAllMeta();
    return projects.map((p) => {
      const m = all[p.id];
      if (!m) return p;
      return {
        ...p,
        favorite: m.favorite ?? p.favorite ?? false,
        musical_key: m.musical_key ?? p.musical_key ?? '',
        difficulty: m.difficulty ?? p.difficulty ?? 0,
        notes: m.notes ?? p.notes ?? '',
        voice_label: m.voice_label ?? p.voice_label ?? '',
      };
    });
  },

  saveProjectMeta(projectId: string, patch: ProjectLibraryMeta): ProjectLibraryMeta {
    const all = this.getAllMeta();
    const merged: ProjectLibraryMeta = { ...(all[projectId] || {}), ...patch };
    all[projectId] = merged;
    writeJson(EXTRAS_KEY, all);
    return merged;
  },

  // ---- Setlists (concert / practice playlists) ----
  listSetlists(): SetlistInfo[] {
    const list = readJson<SetlistInfo[]>(SETLISTS_KEY, []);
    if (list.length === 0) {
      const now = new Date().toISOString().slice(0, 19);
      const starter: SetlistInfo = {
        id: 'setlist-practice',
        name: 'Übe-Programm',
        project_ids: ['demo-chopin-op28-4', 'demo-fur-elise', 'demo-mozart-k545'],
        created_at: now,
        updated_at: now,
      };
      writeJson(SETLISTS_KEY, [starter]);
      return [starter];
    }
    return list;
  },

  saveSetlists(list: SetlistInfo[]): SetlistInfo[] {
    writeJson(SETLISTS_KEY, list);
    return list;
  },

  createSetlist(name: string): SetlistInfo[] {
    const clean = name.trim();
    if (!clean) return this.listSetlists();
    const now = new Date().toISOString().slice(0, 19);
    const list = this.listSetlists();
    const next: SetlistInfo = {
      id: `sl-${Date.now().toString(36)}`,
      name: clean,
      project_ids: [],
      created_at: now,
      updated_at: now,
    };
    return this.saveSetlists([next, ...list]);
  },

  deleteSetlist(setlistId: string): SetlistInfo[] {
    const list = this.listSetlists().filter((s) => s.id !== setlistId);
    return this.saveSetlists(list);
  },

  setSetlistItemOverride(
    setlistId: string,
    projectId: string,
    patch: SetlistItemOverride
  ): SetlistInfo[] {
    const now = new Date().toISOString().slice(0, 19);
    const list = this.listSetlists().map((s) => {
      if (s.id !== setlistId) return s;
      const overrides = { ...(s.item_overrides || {}) };
      const merged: SetlistItemOverride = { ...(overrides[projectId] || {}), ...patch };
      if (!merged.transposeSemitones) delete merged.transposeSemitones;
      if (!merged.bpm) delete merged.bpm;
      if (!merged.capo) delete merged.capo;
      if (Object.keys(merged).length === 0) {
        delete overrides[projectId];
      } else {
        overrides[projectId] = merged;
      }
      return { ...s, item_overrides: overrides, updated_at: now };
    });
    return this.saveSetlists(list);
  },

  toggleProjectInSetlist(setlistId: string, projectId: string): SetlistInfo[] {
    const now = new Date().toISOString().slice(0, 19);
    const list = this.listSetlists().map((s) => {
      if (s.id !== setlistId) return s;
      const exists = s.project_ids.includes(projectId);
      const project_ids = exists
        ? s.project_ids.filter((id) => id !== projectId)
        : [...s.project_ids, projectId];
      return { ...s, project_ids, updated_at: now };
    });
    return this.saveSetlists(list);
  },

  moveProjectInSetlist(setlistId: string, index: number, dir: -1 | 1): SetlistInfo[] {
    const now = new Date().toISOString().slice(0, 19);
    const list = this.listSetlists().map((s) => {
      if (s.id !== setlistId) return s;
      const target = index + dir;
      if (target < 0 || target >= s.project_ids.length) return s;
      const copy = [...s.project_ids];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return { ...s, project_ids: copy, updated_at: now };
    });
    return this.saveSetlists(list);
  },

  reorderProjectInSetlist(setlistId: string, fromIdx: number, toIdx: number): SetlistInfo[] {
    if (fromIdx === toIdx) return this.listSetlists();
    const now = new Date().toISOString().slice(0, 19);
    const list = this.listSetlists().map((s) => {
      if (s.id !== setlistId) return s;
      if (
        fromIdx < 0 ||
        toIdx < 0 ||
        fromIdx >= s.project_ids.length ||
        toIdx >= s.project_ids.length
      ) {
        return s;
      }
      const copy = [...s.project_ids];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return { ...s, project_ids: copy, updated_at: now };
    });
    return this.saveSetlists(list);
  },

  removeProjectReferences(projectId: string): SetlistInfo[] {
    const all = this.getAllMeta();
    if (projectId in all) {
      delete all[projectId];
      writeJson(EXTRAS_KEY, all);
    }
    const allAnn = readJson<Record<string, AnnotationStroke[]>>(ANNOTATIONS_KEY, {});
    if (projectId in allAnn) {
      delete allAnn[projectId];
      writeJson(ANNOTATIONS_KEY, allAnn);
    }
    for (const storeKey of [
      STAMPS_KEY,
      LINKS_KEY,
      BOOKMARKS_KEY,
      LAYERS_KEY,
      MEASURE_BOXES_KEY,
      PAGE_TRANSFORMS_KEY,
    ]) {
      const m = readJson<Record<string, unknown[]>>(storeKey, {});
      if (projectId in m) {
        delete m[projectId];
        writeJson(storeKey, m);
      }
    }
    const now = new Date().toISOString().slice(0, 19);
    const list = this.listSetlists().map((s) =>
      s.project_ids.includes(projectId)
        ? { ...s, project_ids: s.project_ids.filter((id) => id !== projectId), updated_at: now }
        : s
    );
    return this.saveSetlists(list);
  },

  upsertSetlist(name: string, projectIds: string[]): SetlistInfo[] {
    const clean = name.trim() || 'Importierte Mappe';
    const now = new Date().toISOString().slice(0, 19);
    const uniqueIds = Array.from(new Set(projectIds));
    const list = this.listSetlists();
    const next: SetlistInfo = {
      id: `sl-${Date.now().toString(36)}`,
      name: clean,
      project_ids: uniqueIds,
      created_at: now,
      updated_at: now,
    };
    return this.saveSetlists([next, ...list]);
  },

  // ---- Per-project handwritten annotations (normalized 0..1000 SVG strokes) ----
  getAnnotations(projectId: string): AnnotationStroke[] {
    const all = readJson<Record<string, AnnotationStroke[]>>(ANNOTATIONS_KEY, {});
    return Array.isArray(all[projectId]) ? all[projectId] : [];
  },

  saveAnnotations(projectId: string, strokes: AnnotationStroke[]): void {
    const all = readJson<Record<string, AnnotationStroke[]>>(ANNOTATIONS_KEY, {});
    all[projectId] = strokes;
    writeJson(ANNOTATIONS_KEY, all);
  },

  clearAnnotations(projectId: string): void {
    const all = readJson<Record<string, AnnotationStroke[]>>(ANNOTATIONS_KEY, {});
    if (projectId in all) {
      delete all[projectId];
      writeJson(ANNOTATIONS_KEY, all);
    }
  },

  // ---- Annotation Stamps (text, dynamics, fingerings) ----
  getStamps(projectId: string): AnnotationStamp[] {
    const all = readJson<Record<string, AnnotationStamp[]>>(STAMPS_KEY, {});
    return Array.isArray(all[projectId]) ? all[projectId] : [];
  },

  saveStamps(projectId: string, stamps: AnnotationStamp[]): void {
    const all = readJson<Record<string, AnnotationStamp[]>>(STAMPS_KEY, {});
    all[projectId] = stamps;
    writeJson(STAMPS_KEY, all);
  },

  // ---- Interactive Page Jump Links (D.S., Coda, Repeats) ----
  getJumpLinks(projectId: string): ScoreJumpLink[] {
    const all = readJson<Record<string, ScoreJumpLink[]>>(LINKS_KEY, {});
    return Array.isArray(all[projectId]) ? all[projectId] : [];
  },

  saveJumpLinks(projectId: string, links: ScoreJumpLink[]): void {
    const all = readJson<Record<string, ScoreJumpLink[]>>(LINKS_KEY, {});
    all[projectId] = links;
    writeJson(LINKS_KEY, all);
  },

  // ---- Multi-page Bookmarks / Pieces in a Songbook ----
  getBookmarks(projectId: string): ScoreBookmark[] {
    const all = readJson<Record<string, ScoreBookmark[]>>(BOOKMARKS_KEY, {});
    return Array.isArray(all[projectId]) ? all[projectId] : [];
  },

  saveBookmarks(projectId: string, bookmarks: ScoreBookmark[]): void {
    const all = readJson<Record<string, ScoreBookmark[]>>(BOOKMARKS_KEY, {});
    all[projectId] = bookmarks;
    writeJson(BOOKMARKS_KEY, all);
  },

  // ---- Named annotation layers (e.g. "Dirigent", "Probe", "Fingersätze") ----
  getLayers(projectId: string): AnnotationLayer[] {
    const all = readJson<Record<string, AnnotationLayer[]>>(LAYERS_KEY, {});
    const list = all[projectId];
    if (!Array.isArray(list) || list.length === 0) {
      return DEFAULT_ANNOTATION_LAYERS.map((l) => ({ ...l }));
    }
    return list
      .filter((l) => l && typeof l.id === 'number')
      .map((l) => ({ id: l.id, name: String(l.name || `Ebene ${l.id}`), visible: l.visible !== false }));
  },

  saveLayers(projectId: string, layers: AnnotationLayer[]): void {
    const all = readJson<Record<string, AnnotationLayer[]>>(LAYERS_KEY, {});
    all[projectId] = layers;
    writeJson(LAYERS_KEY, all);
  },

  // ---- Recognized measure bounding boxes (for live playback cursor over original photo) ----
  getMeasureBoxes(projectId: string): ScoreMeasureBox[] {
    const all = readJson<Record<string, ScoreMeasureBox[]>>(MEASURE_BOXES_KEY, {});
    return Array.isArray(all[projectId]) ? all[projectId] : [];
  },

  saveMeasureBoxes(projectId: string, boxes: ScoreMeasureBox[]): void {
    const all = readJson<Record<string, ScoreMeasureBox[]>>(MEASURE_BOXES_KEY, {});
    all[projectId] = boxes;
    writeJson(MEASURE_BOXES_KEY, all);
  },

  // ---- Non-destructive per-page crop/transform metadata ----
  getPageTransforms(projectId: string): Record<string, PageTransformMeta> {
    const all = readJson<Record<string, Record<string, PageTransformMeta>>>(PAGE_TRANSFORMS_KEY, {});
    return all[projectId] ?? {};
  },

  savePageTransform(projectId: string, pageId: string, meta: PageTransformMeta | null): void {
    const all = readJson<Record<string, Record<string, PageTransformMeta>>>(PAGE_TRANSFORMS_KEY, {});
    const cur = { ...(all[projectId] ?? {}) };
    if (meta) {
      cur[pageId] = meta;
    } else {
      delete cur[pageId];
    }
    all[projectId] = cur;
    writeJson(PAGE_TRANSFORMS_KEY, all);
  },
};
