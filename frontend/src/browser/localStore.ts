import type {
  EngineMode,
  LibraryTaxonomy,
  PageInfo,
  ProjectInfo,
  SourceType,
  SystemCapabilities,
} from '../types';
import {
  analyzeMusicXmlString,
  mergeMusicXmlStrings,
  musicXmlToMidiInBrowser,
  recognizeImageInBrowser,
} from './browserOmr';
import { splitPdfInBrowser } from './pdfSplit';

const DB_NAME = 'musiscan_local_v1';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BLOBS = 'blobs';
const SEEDED_FLAG = 'musiscan_demo_seeded_v2';

const DEFAULT_GENRES = ['Klassik', 'Pop', 'Jazz', 'Filmmusik', 'Etüde', 'Volkslied', 'Chor'];

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName: string, value: unknown, key?: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    if (key !== undefined) {
      tx.objectStore(storeName).put(value, key);
    } else {
      tx.objectStore(storeName).put(value);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const clean = t.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function uid(len = 10): string {
  return Math.random().toString(36).slice(2, 2 + len);
}

// Keep lightweight object URL cache for blobs in memory
const blobUrlCache = new Map<string, string>();

async function getBlobUrl(blobKey: string): Promise<string | null> {
  if (blobUrlCache.has(blobKey)) {
    return blobUrlCache.get(blobKey)!;
  }
  const blob = await idbGet<Blob>(STORE_BLOBS, blobKey);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  blobUrlCache.set(blobKey, url);
  return url;
}

function invalidateBlobUrl(blobKey: string): void {
  const existing = blobUrlCache.get(blobKey);
  if (existing) {
    URL.revokeObjectURL(existing);
    blobUrlCache.delete(blobKey);
  }
}

async function ensureDemoSeeded(): Promise<void> {
  if (localStorage.getItem(SEEDED_FLAG)) return;
  const existing = await idbGetAll<ProjectInfo>(STORE_PROJECTS);
  if (existing.length > 0) {
    localStorage.setItem(SEEDED_FLAG, '1');
    return;
  }

  try {
    const [imgRes, xmlRes, midRes] = await Promise.all([
      fetch('./demo/fur_elise.png'),
      fetch('./demo/fur_elise.musicxml'),
      fetch('./demo/fur_elise.mid'),
    ]);
    if (!imgRes.ok || !xmlRes.ok) return;

    const imgBlob = await imgRes.blob();
    const xmlText = await xmlRes.text();
    const midBlob = midRes.ok ? await midRes.blob() : null;
    const stats = analyzeMusicXmlString(xmlText);

    const projectId = 'demo-fur-elise';
    const pageId = 'p1';
    const now = new Date().toISOString().slice(0, 19);

    const project: ProjectInfo = {
      id: projectId,
      name: 'Für Elise (Demo-Scan)',
      artist: 'Ludwig van Beethoven',
      genre: 'Klassik',
      tags: ['Klavier', 'Demo', '100% MIDI-Check'],
      source_type: 'scan',
      created_at: now,
      updated_at: now,
      pages: [
        {
          id: pageId,
          filename: 'fur_elise_Seite_1.png',
          order: 0,
          status: 'done',
          engine_used: 'hybrid',
          error_message: null,
          duration_sec: 18.4,
          measure_count: stats.measureCount,
          note_count: stats.noteCount,
          has_musicxml: true,
          has_midi: !!midBlob,
          width: 0,
          height: 0,
          created_at: now,
        },
      ],
      has_merged_musicxml: true,
      has_merged_midi: !!midBlob,
      total_measures: stats.measureCount,
      total_notes: stats.noteCount,
    };

    const xmlBlob = new Blob([xmlText], { type: 'application/vnd.recordare.musicxml+xml' });
    await idbPut(STORE_BLOBS, imgBlob, `img:${projectId}:${pageId}`);
    await idbPut(STORE_BLOBS, xmlBlob, `xml:${projectId}:${pageId}`);
    await idbPut(STORE_BLOBS, xmlBlob, `merged_xml:${projectId}`);
    if (midBlob) {
      await idbPut(STORE_BLOBS, midBlob, `mid:${projectId}:${pageId}`);
      await idbPut(STORE_BLOBS, midBlob, `merged_mid:${projectId}`);
    }
    await idbPut(STORE_PROJECTS, project);
    localStorage.setItem(SEEDED_FLAG, '1');
  } catch {
    // ignore if offline on first load
  }
}

async function rebuildLocalMerged(project: ProjectInfo): Promise<ProjectInfo> {
  project.pages.sort((a, b) => a.order - b.order);
  const xmlStrings: string[] = [];

  for (const p of project.pages) {
    if (p.status !== 'done') continue;
    const blob = await idbGet<Blob>(STORE_BLOBS, `xml:${project.id}:${p.id}`);
    if (blob) {
      xmlStrings.push(await blob.text());
    }
  }

  const mXmlKey = `merged_xml:${project.id}`;
  const mMidKey = `merged_mid:${project.id}`;
  invalidateBlobUrl(mXmlKey);
  invalidateBlobUrl(mMidKey);

  if (xmlStrings.length === 0) {
    project.has_merged_musicxml = false;
    project.has_merged_midi = false;
    project.total_measures = 0;
    project.total_notes = 0;
  } else {
    const mergedXml = mergeMusicXmlStrings(xmlStrings, project.name);
    const xmlBlob = new Blob([mergedXml], { type: 'application/vnd.recordare.musicxml+xml' });
    await idbPut(STORE_BLOBS, xmlBlob, mXmlKey);

    const midiBlob = await musicXmlToMidiInBrowser(mergedXml);
    if (midiBlob) {
      await idbPut(STORE_BLOBS, midiBlob, mMidKey);
    }

    const stats = analyzeMusicXmlString(mergedXml);
    project.has_merged_musicxml = true;
    project.has_merged_midi = !!midiBlob;
    project.total_measures = stats.measureCount;
    project.total_notes = stats.noteCount;
  }

  project.updated_at = new Date().toISOString().slice(0, 19);
  await idbPut(STORE_PROJECTS, project);
  return project;
}

export const localStore = {
  getCapabilities(): SystemCapabilities {
    return {
      has_gpu: false,
      gpu_name: null,
      recommended_engine: 'pro',
      engines: [
        {
          id: 'pro',
          name: 'Browser-KI (SMT++ 16 MB WASM)',
          short_label: 'Browser-OMR (WASM)',
          description:
            'Läuft 100 % lokal direkt im Browser auf GitHub Pages – ohne Server, ohne Python! Lädt das 16 MB große SMT++ GGUF-Modell einmalig in den Browser-Cache.',
          supports_handwriting: true,
          available: true,
          status_message: 'Bereit direkt im Browser (WebAssembly)',
          recommended_for: 'Direkte Nutzung auf GitHub Pages (Handy & Desktop, offline-fähig)',
        },
      ],
    };
  },

  async listProjects(): Promise<ProjectInfo[]> {
    await ensureDemoSeeded();
    const list = await idbGetAll<ProjectInfo>(STORE_PROJECTS);
    return list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },

  async getTaxonomy(): Promise<LibraryTaxonomy> {
    const projects = await this.listProjects();
    const artists = new Map<string, string>();
    const genres = new Map<string, string>(DEFAULT_GENRES.map((g) => [g.toLowerCase(), g]));
    const tags = new Map<string, string>();

    for (const p of projects) {
      if (p.artist.trim()) artists.set(p.artist.trim().toLowerCase(), p.artist.trim());
      if (p.genre.trim()) genres.set(p.genre.trim().toLowerCase(), p.genre.trim());
      for (const t of p.tags) {
        if (t.trim()) tags.set(t.trim().toLowerCase(), t.trim());
      }
    }

    return {
      artists: Array.from(artists.values()).sort((a, b) => a.localeCompare(b, 'de')),
      genres: Array.from(genres.values()).sort((a, b) => a.localeCompare(b, 'de')),
      tags: Array.from(tags.values()).sort((a, b) => a.localeCompare(b, 'de')),
    };
  },

  async createProject(
    name: string,
    extra?: { artist?: string; genre?: string; tags?: string[]; source_type?: SourceType }
  ): Promise<ProjectInfo> {
    const now = new Date().toISOString().slice(0, 19);
    const project: ProjectInfo = {
      id: uid(10),
      name: name.trim() || 'Neues Notenprojekt',
      artist: (extra?.artist || '').trim(),
      genre: (extra?.genre || '').trim(),
      tags: normalizeTags(extra?.tags || []),
      source_type: extra?.source_type || 'scan',
      created_at: now,
      updated_at: now,
      pages: [],
      has_merged_musicxml: false,
      has_merged_midi: false,
      total_measures: 0,
      total_notes: 0,
    };
    await idbPut(STORE_PROJECTS, project);
    return project;
  },

  async updateProject(
    projectId: string,
    patch: {
      name?: string;
      artist?: string;
      genre?: string;
      tags?: string[];
      page_order?: string[];
    }
  ): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');

    if (patch.name !== undefined) project.name = patch.name.trim() || project.name;
    if (patch.artist !== undefined) project.artist = patch.artist.trim();
    if (patch.genre !== undefined) project.genre = patch.genre.trim();
    if (patch.tags !== undefined) project.tags = normalizeTags(patch.tags);

    let reordered = false;
    if (patch.page_order) {
      const orderMap = new Map(patch.page_order.map((id, idx) => [id, idx]));
      project.pages.forEach((p) => {
        if (orderMap.has(p.id)) p.order = orderMap.get(p.id)!;
      });
      project.pages.sort((a, b) => a.order - b.order);
      project.pages.forEach((p, idx) => (p.order = idx));
      reordered = true;
    }

    project.updated_at = new Date().toISOString().slice(0, 19);
    await idbPut(STORE_PROJECTS, project);

    if (reordered && project.pages.some((p) => p.status === 'done')) {
      return rebuildLocalMerged(project);
    }
    return project;
  },

  async deleteProject(projectId: string): Promise<void> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (project) {
      for (const p of project.pages) {
        for (const prefix of ['img', 'xml', 'mid']) {
          const k = `${prefix}:${projectId}:${p.id}`;
          invalidateBlobUrl(k);
          await idbDelete(STORE_BLOBS, k);
        }
      }
      invalidateBlobUrl(`merged_xml:${projectId}`);
      invalidateBlobUrl(`merged_mid:${projectId}`);
      await idbDelete(STORE_BLOBS, `merged_xml:${projectId}`);
      await idbDelete(STORE_BLOBS, `merged_mid:${projectId}`);
    }
    await idbDelete(STORE_PROJECTS, projectId);
  },

  async uploadPages(projectId: string, files: File[]): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');

    for (const file of files) {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      if (isPdf) {
        const rendered = await splitPdfInBrowser(file);
        for (const r of rendered) {
          const pageId = uid(8);
          await idbPut(STORE_BLOBS, r.blob, `img:${projectId}:${pageId}`);
          project.pages.push({
            id: pageId,
            filename: r.filename,
            order: project.pages.length,
            status: 'pending',
            engine_used: null,
            error_message: null,
            duration_sec: null,
            note_count: 0,
            measure_count: 0,
            has_musicxml: false,
            has_midi: false,
            width: r.width,
            height: r.height,
            created_at: new Date().toISOString().slice(0, 19),
          });
        }
      } else {
        const pageId = uid(8);
        await idbPut(STORE_BLOBS, file, `img:${projectId}:${pageId}`);
        project.pages.push({
          id: pageId,
          filename: file.name || 'Kamera_Scan.jpg',
          order: project.pages.length,
          status: 'pending',
          engine_used: null,
          error_message: null,
          duration_sec: null,
          note_count: 0,
          measure_count: 0,
          has_musicxml: false,
          has_midi: false,
          width: 0,
          height: 0,
          created_at: new Date().toISOString().slice(0, 19),
        });
      }
    }

    project.updated_at = new Date().toISOString().slice(0, 19);
    await idbPut(STORE_PROJECTS, project);
    return project;
  },

  async importScore(projectId: string, file: File): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');

    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.musicxml') && !lower.endsWith('.xml')) {
      throw new Error(
        'Im reinen Browser-Modus werden .musicxml / .xml Dateien direkt importiert (für .mxl/.mid bitte lokales Backend verbinden).'
      );
    }

    const xmlText = await file.text();
    const xmlBlob = new Blob([xmlText], { type: 'application/vnd.recordare.musicxml+xml' });
    const midiBlob = await musicXmlToMidiInBrowser(xmlText);

    const mXmlKey = `merged_xml:${projectId}`;
    const mMidKey = `merged_mid:${projectId}`;
    invalidateBlobUrl(mXmlKey);
    invalidateBlobUrl(mMidKey);

    await idbPut(STORE_BLOBS, xmlBlob, mXmlKey);
    if (midiBlob) await idbPut(STORE_BLOBS, midiBlob, mMidKey);

    const stats = analyzeMusicXmlString(xmlText);
    project.has_merged_musicxml = true;
    project.has_merged_midi = !!midiBlob;
    project.total_measures = stats.measureCount;
    project.total_notes = stats.noteCount;
    project.source_type = 'import';
    project.updated_at = new Date().toISOString().slice(0, 19);
    await idbPut(STORE_PROJECTS, project);
    return project;
  },

  async deletePage(projectId: string, pageId: string): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');

    project.pages = project.pages.filter((p) => p.id !== pageId);
    project.pages.forEach((p, idx) => (p.order = idx));

    for (const prefix of ['img', 'xml', 'mid']) {
      const k = `${prefix}:${projectId}:${pageId}`;
      invalidateBlobUrl(k);
      await idbDelete(STORE_BLOBS, k);
    }

    return rebuildLocalMerged(project);
  },

  async recognizePage(
    projectId: string,
    pageId: string,
    _engine: EngineMode,
    onStatus?: (msg: string) => void
  ): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');
    const page = project.pages.find((p) => p.id === pageId);
    if (!page) throw new Error('Seite nicht gefunden.');

    const imgBlob = await idbGet<Blob>(STORE_BLOBS, `img:${projectId}:${pageId}`);
    if (!imgBlob) throw new Error('Seitenbild nicht im Browser-Speicher gefunden.');

    const t0 = performance.now();
    try {
      const { musicxml, midiBlob } = await recognizeImageInBrowser(imgBlob, onStatus);
      const xmlBlob = new Blob([musicxml], { type: 'application/vnd.recordare.musicxml+xml' });
      const xmlKey = `xml:${projectId}:${pageId}`;
      const midKey = `mid:${projectId}:${pageId}`;
      invalidateBlobUrl(xmlKey);
      invalidateBlobUrl(midKey);
      await idbPut(STORE_BLOBS, xmlBlob, xmlKey);
      if (midiBlob) await idbPut(STORE_BLOBS, midiBlob, midKey);

      const stats = analyzeMusicXmlString(musicxml);
      page.status = 'done';
      page.engine_used = 'pro';
      page.duration_sec = Math.round(((performance.now() - t0) / 1000) * 10) / 10;
      page.measure_count = stats.measureCount;
      page.note_count = stats.noteCount;
      page.has_musicxml = true;
      page.has_midi = !!midiBlob;
      page.error_message = null;
    } catch (err) {
      page.status = 'error';
      page.engine_used = 'pro';
      page.duration_sec = Math.round(((performance.now() - t0) / 1000) * 10) / 10;
      page.error_message = err instanceof Error ? err.message : String(err);
    }

    await idbPut(STORE_PROJECTS, project);
    return rebuildLocalMerged(project);
  },

  async recognizeProject(
    projectId: string,
    engine: EngineMode,
    force = false,
    onStatus?: (msg: string) => void
  ): Promise<ProjectInfo> {
    let project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');
    project.pages.sort((a, b) => a.order - b.order);

    for (let i = 0; i < project.pages.length; i++) {
      const p = project.pages[i];
      if (force || p.status !== 'done') {
        onStatus?.(`Seite ${i + 1}/${project.pages.length}: ${p.filename}…`);
        project = await this.recognizePage(projectId, p.id, engine, onStatus);
      }
    }
    return project;
  },

  getPageImageUrl: (projectId: string, pageId: string) => getBlobUrl(`img:${projectId}:${pageId}`),
  getPageMusicXmlUrl: (projectId: string, pageId: string) =>
    getBlobUrl(`xml:${projectId}:${pageId}`),
  getPageMidiUrl: (projectId: string, pageId: string) => getBlobUrl(`mid:${projectId}:${pageId}`),
  getMergedMusicXmlUrl: (projectId: string) => getBlobUrl(`merged_xml:${projectId}`),
  getMergedMidiUrl: (projectId: string) => getBlobUrl(`merged_mid:${projectId}`),
};
