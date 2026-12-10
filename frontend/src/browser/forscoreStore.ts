import type { ProjectInfo, SetlistInfo } from '../types';

const SETLISTS_KEY = 'musiscan_setlists_v1';
const EXTRAS_KEY = 'musiscan_forscore_meta_v1';

export interface ProjectForScoreMeta {
  favorite?: boolean;
  musical_key?: string;
  difficulty?: number;
  notes?: string;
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

export const forscoreStore = {
  // ---- Project musical extras (Favorite, Key, Difficulty, Notes) ----
  getAllMeta(): Record<string, ProjectForScoreMeta> {
    return readJson<Record<string, ProjectForScoreMeta>>(EXTRAS_KEY, {});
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
      };
    });
  },

  saveProjectMeta(projectId: string, patch: ProjectForScoreMeta): ProjectForScoreMeta {
    const all = this.getAllMeta();
    const merged: ProjectForScoreMeta = { ...(all[projectId] || {}), ...patch };
    all[projectId] = merged;
    writeJson(EXTRAS_KEY, all);
    return merged;
  },

  // ---- Setlists (forScore-style concert / practice playlists) ----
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

  removeProjectReferences(projectId: string): SetlistInfo[] {
    const all = this.getAllMeta();
    if (projectId in all) {
      delete all[projectId];
      writeJson(EXTRAS_KEY, all);
    }
    const now = new Date().toISOString().slice(0, 19);
    const list = this.listSetlists().map((s) =>
      s.project_ids.includes(projectId)
        ? { ...s, project_ids: s.project_ids.filter((id) => id !== projectId), updated_at: now }
        : s
    );
    return this.saveSetlists(list);
  },
};
