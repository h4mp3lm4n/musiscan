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
import {
  getTauriCapabilities,
  isTauriNative,
  recognizeViaTauriNative,
  type OmrCvProgress,
} from '../native/tauriBridge';
import { splitPdfInBrowser } from './pdfSplit';
import { scoreLibraryStore } from './scoreLibraryStore';

const DB_NAME = 'musiscan_local_v1';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BLOBS = 'blobs';
const SEEDED_FLAG = 'musiscan_demo_seeded_v8';

const DEFAULT_GENRES = [
  'Klassik',
  'Romantik',
  'Pop',
  'Jazz',
  'Filmmusik',
  'Etüde',
  'Volkslied',
  'Chor',
];

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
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
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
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

// Keep LRU-bounded object URL cache for blobs in memory (protecting the active project from eviction)
const MAX_BLOB_CACHE_ENTRIES = 48;
let protectedProjectId: string | null = null;
const blobUrlCache = new Map<string, string>();

function isProtectedBlobKey(blobKey: string): boolean {
  return Boolean(protectedProjectId && blobKey.includes(`:${protectedProjectId}`));
}

function evictBlobCacheIfNeeded(): void {
  if (blobUrlCache.size <= MAX_BLOB_CACHE_ENTRIES) return;
  for (const [k, url] of blobUrlCache.entries()) {
    if (blobUrlCache.size <= MAX_BLOB_CACHE_ENTRIES) break;
    if (isProtectedBlobKey(k)) continue;
    URL.revokeObjectURL(url);
    blobUrlCache.delete(k);
  }
}

async function getBlobUrl(blobKey: string): Promise<string | null> {
  const cached = blobUrlCache.get(blobKey);
  if (cached) {
    // Refresh recency for LRU ordering
    blobUrlCache.delete(blobKey);
    blobUrlCache.set(blobKey, cached);
    return cached;
  }
  const blob = await idbGet<Blob>(STORE_BLOBS, blobKey);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  blobUrlCache.set(blobKey, url);
  evictBlobCacheIfNeeded();
  return url;
}

function invalidateBlobUrl(blobKey: string): void {
  const existing = blobUrlCache.get(blobKey);
  if (existing) {
    URL.revokeObjectURL(existing);
    blobUrlCache.delete(blobKey);
  }
}

const DEMO_CHOPIN_FIX_FLAG = 'musiscan_demo_chopin_44_v3';

async function ensureDemoSeeded(): Promise<void> {
  if (localStorage.getItem(SEEDED_FLAG)) {
    if (!localStorage.getItem(DEMO_CHOPIN_FIX_FLAG)) {
      try {
        localStorage.removeItem('musiscan_measure_boxes:demo-chopin-28-4');
        const chopin = await idbGet<ProjectInfo>(STORE_PROJECTS, 'demo-chopin-28-4');
        if (chopin && chopin.pages.length > 0) {
          const res = await fetch('./demo/chopin_op28_4.musicxml');
          if (res.ok) {
            const xmlText = await res.text();
            const xmlBlob = new Blob([xmlText], {
              type: 'application/vnd.recordare.musicxml+xml',
            });
            const pageId = chopin.pages[0].id;
            await idbPut(STORE_BLOBS, xmlBlob, `xml:${chopin.id}:${pageId}`);
            await idbPut(STORE_BLOBS, xmlBlob, `merged_xml:${chopin.id}`);
            invalidateBlobUrl(`xml:${chopin.id}:${pageId}`);
            invalidateBlobUrl(`merged_xml:${chopin.id}`);
          }
        }
        localStorage.setItem(DEMO_CHOPIN_FIX_FLAG, '1');
      } catch {
        // ignore if offline
      }
    }
    return;
  }

  const demoSpecs: Array<{
    id: string;
    name: string;
    artist: string;
    genre: string;
    tags: string[];
    imgUrl: string;
    imgName: string;
    xmlUrl?: string;
    midUrl?: string;
    engine?: EngineMode;
  }> = [
    {
      id: 'demo-chopin-28-4',
      name: 'Prélude e-Moll (Op. 28 Nr. 4)',
      artist: 'Frédéric Chopin',
      genre: 'Romantik',
      tags: ['Klavier', 'Prélude', 'Druck-Scan'],
      imgUrl: './demo/chopin_op28_4.png',
      imgName: 'chopin_op28_4_Seite_1.png',
      xmlUrl: './demo/chopin_op28_4.musicxml',
      midUrl: './demo/chopin_op28_4.mid',
    },
    {
      id: 'demo-fur-elise',
      name: 'Für Elise (WoO 59)',
      artist: 'Ludwig van Beethoven',
      genre: 'Klassik',
      tags: ['Klavier', 'Druck-Scan', '100% MIDI-Check'],
      imgUrl: './demo/fur_elise.png',
      imgName: 'fur_elise_Seite_1.png',
      xmlUrl: './demo/fur_elise.musicxml',
      midUrl: './demo/fur_elise.mid',
    },
    {
      id: 'demo-mozart-k545',
      name: 'Sonata facile (KV 545)',
      artist: 'Wolfgang Amadeus Mozart',
      genre: 'Klassik',
      tags: ['Klavier', 'Druck-Scan', '100% MIDI-Check'],
      imgUrl: './demo/mozart_k545.png',
      imgName: 'mozart_k545_Seite_1.png',
      xmlUrl: './demo/mozart_k545.musicxml',
      midUrl: './demo/mozart_k545.mid',
    },
    {
      id: 'demo-hw-salam-al-bey',
      name: 'Salam al-Bey (Handschrift · Melodie)',
      artist: 'Traditionell (Tunesien)',
      genre: 'Volkslied',
      tags: ['Handschrift', 'Melodie', 'Einsteiger'],
      imgUrl: './demo/hw_salam_al_bey.jpg',
      imgName: 'salam_al_bey_handschrift.jpg',
      xmlUrl: './demo/hw_salam_al_bey.musicxml',
      engine: 'handwriting',
    },
    {
      id: 'demo-hw-frank-johnson',
      name: 'Silver Crown Cotillion (1820 · Handschrift)',
      artist: 'Frank Johnson',
      genre: 'Klassik',
      tags: ['Handschrift', 'Klavier', 'Manuskript'],
      imgUrl: './demo/hw_frank_johnson_1820.jpg',
      imgName: 'frank_johnson_1820_handschrift.jpg',
      xmlUrl: './demo/hw_frank_johnson_1820.musicxml',
      engine: 'handwriting',
    },
    {
      id: 'demo-hw-internationale',
      name: "L'Internationale (1888 · Gesang & Klavier)",
      artist: 'Pierre De Geyter',
      genre: 'Chor',
      tags: ['Handschrift', 'Gesang + Klavier', 'Mehrstimmig'],
      imgUrl: './demo/hw_internationale_1888.jpg',
      imgName: 'internationale_1888_handschrift.jpg',
      xmlUrl: './demo/hw_internationale_1888.musicxml',
      engine: 'handwriting',
    },
  ];

  try {
    // Non-destructive catalog migration: remove superseded legacy demos only, never touch user scans!
    for (const legacyId of ['demo-ode-hw', 'demo-chopin-op53-hw']) {
      const oldProj = await idbGet<ProjectInfo>(STORE_PROJECTS, legacyId);
      if (oldProj) {
        await idbDelete(STORE_PROJECTS, legacyId);
        for (const p of oldProj.pages) {
          for (const prefix of ['img', 'xml', 'mid']) {
            const k = `${prefix}:${legacyId}:${p.id}`;
            invalidateBlobUrl(k);
            await idbDelete(STORE_BLOBS, k);
          }
        }
        invalidateBlobUrl(`merged_xml:${legacyId}`);
        invalidateBlobUrl(`merged_mid:${legacyId}`);
        await idbDelete(STORE_BLOBS, `merged_xml:${legacyId}`);
        await idbDelete(STORE_BLOBS, `merged_mid:${legacyId}`);
      }
    }

    const now = new Date().toISOString().slice(0, 19);
    for (const spec of demoSpecs) {
      const imgRes = await fetch(spec.imgUrl);
      if (!imgRes.ok) continue;
      const imgBlob = await imgRes.blob();

      let xmlText: string | null = null;
      let midBlob: Blob | null = null;
      if (spec.xmlUrl) {
        const xmlRes = await fetch(spec.xmlUrl);
        if (xmlRes.ok) xmlText = await xmlRes.text();
      }
      if (spec.midUrl) {
        const midRes = await fetch(spec.midUrl);
        if (midRes.ok) midBlob = await midRes.blob();
      } else if (xmlText) {
        try {
          midBlob = await musicXmlToMidiInBrowser(xmlText);
        } catch {
          midBlob = null;
        }
      }

      const stats = xmlText
        ? analyzeMusicXmlString(xmlText)
        : { partCount: 0, measureCount: 0, noteCount: 0 };
      const pageId = 'p1';

      const project: ProjectInfo = {
        id: spec.id,
        name: spec.name,
        artist: spec.artist,
        genre: spec.genre,
        tags: spec.tags,
        source_type: 'scan',
        created_at: now,
        updated_at: now,
        pages: [
          {
            id: pageId,
            filename: spec.imgName,
            order: 0,
            status: xmlText ? 'done' : 'pending',
            engine_used: xmlText ? (spec.engine ?? 'hybrid') : null,
            error_message: null,
            duration_sec: xmlText ? 14.5 : null,
            measure_count: stats.measureCount,
            note_count: stats.noteCount,
            has_musicxml: !!xmlText,
            has_midi: !!midBlob,
            width: 0,
            height: 0,
            created_at: now,
          },
        ],
        has_merged_musicxml: !!xmlText,
        has_merged_midi: !!midBlob,
        total_measures: stats.measureCount,
        total_notes: stats.noteCount,
      };

      await idbPut(STORE_BLOBS, imgBlob, `img:${spec.id}:${pageId}`);
      if (xmlText) {
        const xmlBlob = new Blob([xmlText], { type: 'application/vnd.recordare.musicxml+xml' });
        await idbPut(STORE_BLOBS, xmlBlob, `xml:${spec.id}:${pageId}`);
        await idbPut(STORE_BLOBS, xmlBlob, `merged_xml:${spec.id}`);
      }
      if (midBlob) {
        await idbPut(STORE_BLOBS, midBlob, `mid:${spec.id}:${pageId}`);
        await idbPut(STORE_BLOBS, midBlob, `merged_mid:${spec.id}`);
      }
      invalidateBlobUrl(`img:${spec.id}:${pageId}`);
      invalidateBlobUrl(`xml:${spec.id}:${pageId}`);
      invalidateBlobUrl(`merged_xml:${spec.id}`);
      invalidateBlobUrl(`merged_mid:${spec.id}`);
      await idbPut(STORE_PROJECTS, project);
    }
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
  async getCapabilitiesAsync(): Promise<SystemCapabilities> {
    const tauriCaps = await getTauriCapabilities();
    if (tauriCaps) return tauriCaps;
    return this.getCapabilities();
  },

  getCapabilities(): SystemCapabilities {
    return {
      has_gpu: false,
      gpu_name: null,
      recommended_engine: 'pro',
      engines: [
        {
          id: 'pro',
          name: 'Browser-KI (SMT++ WASM)',
          short_label: 'Browser-OMR',
          description:
            'Direkte Notenerkennung im Browser über WebAssembly mit dem kompakten SMT++ Modell.',
          supports_handwriting: true,
          available: true,
          status_message: 'Bereit im Browser',
          recommended_for: 'Direkte Nutzung im Browser auf Handy & Desktop',
        },
      ],
    };
  },

  async listProjects(): Promise<ProjectInfo[]> {
    await ensureDemoSeeded();
    const list = await idbGetAll<ProjectInfo>(STORE_PROJECTS);
    return list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },

  async resetDemos(): Promise<ProjectInfo[]> {
    localStorage.removeItem(SEEDED_FLAG);
    await ensureDemoSeeded();
    return this.listProjects();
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
        for (const prefix of ['img', 'orig_img', 'xml', 'mid']) {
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

    for (const prefix of ['img', 'orig_img', 'xml', 'mid']) {
      const k = `${prefix}:${projectId}:${pageId}`;
      invalidateBlobUrl(k);
      await idbDelete(STORE_BLOBS, k);
    }

    return rebuildLocalMerged(project);
  },

  async recognizePage(
    projectId: string,
    pageId: string,
    engine: EngineMode,
    onStatus?: (msg: string) => void,
    onCvProgress?: (ev: OmrCvProgress) => void
  ): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');
    const page = project.pages.find((p) => p.id === pageId);
    if (!page) throw new Error('Seite nicht gefunden.');

    const imgBlob = await idbGet<Blob>(STORE_BLOBS, `img:${projectId}:${pageId}`);
    if (!imgBlob) throw new Error('Seitenbild nicht im Browser-Speicher gefunden.');

    const fallbackPreviewUrl = URL.createObjectURL(imgBlob);
    onCvProgress?.({
      percent: 4,
      step: `Lade „${page.filename}“…`,
      stage: 'preprocess',
      preview_data_url: fallbackPreviewUrl,
      pageFilename: page.filename,
    });

    const t0 = performance.now();
    try {
      let musicxml: string;
      let midiBlob: Blob | null;
      let engineUsed: EngineMode = engine;

      if (isTauriNative() && engine !== 'pro') {
        const res = await recognizeViaTauriNative(imgBlob, engine, onStatus, (ev) => {
          onCvProgress?.({
            ...ev,
            pageFilename: page.filename,
          });
        });
        musicxml = res.musicxml;
        engineUsed = res.engineUsed;
        if (engine === 'handwriting' && res.modelVariant === 'hw-fallback-std') {
          onStatus?.('Hinweis: Handschrift-Paket v6 nicht verfügbar – Standardmodell genutzt.');
        }
        midiBlob = await musicXmlToMidiInBrowser(musicxml);
        if (res.measureBoxes && res.measureBoxes.length > 0) {
          const pageIdx = Math.max(
            0,
            project.pages.findIndex((p) => p.id === pageId)
          );
          const offset = project.pages
            .slice(0, pageIdx)
            .reduce((acc, p) => acc + (p.measure_count || 0), 0);
          const existing = scoreLibraryStore.getMeasureBoxes(projectId).filter((b) => b.pageIdx !== pageIdx);
          const nextBoxes = [
            ...existing,
            ...res.measureBoxes.map((b) => ({
              pageIdx,
              measure: offset + b.measure,
              x0: b.x0,
              y0: b.y0,
              x1: b.x1,
              y1: b.y1,
            })),
          ];
          scoreLibraryStore.saveMeasureBoxes(projectId, nextBoxes);
        }
      } else {
        const res = await recognizeImageInBrowser(imgBlob, (msg) => {
          onStatus?.(msg);
          const m = msg.match(/(\d+)\s*%/);
          onCvProgress?.({
            percent: m ? parseInt(m[1], 10) : 50,
            step: msg,
            stage: 'decode',
            pageFilename: page.filename,
          });
        });
        musicxml = res.musicxml;
        midiBlob = res.midiBlob;
        engineUsed = 'pro';
      }

      const xmlBlob = new Blob([musicxml], { type: 'application/vnd.recordare.musicxml+xml' });
      const xmlKey = `xml:${projectId}:${pageId}`;
      const midKey = `mid:${projectId}:${pageId}`;
      invalidateBlobUrl(xmlKey);
      invalidateBlobUrl(midKey);
      await idbPut(STORE_BLOBS, xmlBlob, xmlKey);
      if (midiBlob) await idbPut(STORE_BLOBS, midiBlob, midKey);

      const stats = analyzeMusicXmlString(musicxml);
      page.status = 'done';
      page.engine_used = engineUsed;
      page.duration_sec = Math.round(((performance.now() - t0) / 1000) * 10) / 10;
      page.measure_count = stats.measureCount;
      page.note_count = stats.noteCount;
      page.has_musicxml = true;
      page.has_midi = !!midiBlob;
      page.error_message = null;
    } catch (err) {
      page.status = 'error';
      page.engine_used = engine;
      page.duration_sec = Math.round(((performance.now() - t0) / 1000) * 10) / 10;
      page.error_message = err instanceof Error ? err.message : String(err);
    } finally {
      URL.revokeObjectURL(fallbackPreviewUrl);
    }

    await idbPut(STORE_PROJECTS, project);
    return rebuildLocalMerged(project);
  },

  async recognizeProject(
    projectId: string,
    engine: EngineMode,
    force = false,
    onStatus?: (msg: string) => void,
    onCvProgress?: (ev: OmrCvProgress) => void
  ): Promise<ProjectInfo> {
    let project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');
    project.pages.sort((a, b) => a.order - b.order);

    const targets = project.pages.filter((p) => force || p.status !== 'done');
    const total = Math.max(1, targets.length);
    for (let i = 0; i < targets.length; i++) {
      const p = targets[i];
      onStatus?.(`Seite ${i + 1}/${total}: ${p.filename}…`);
      project = await this.recognizePage(projectId, p.id, engine, onStatus, (ev) => {
        const overallPct = Math.min(99, Math.round(((i + ev.percent / 100) / total) * 100));
        onCvProgress?.({
          ...ev,
          percent: overallPct,
          pageIndex: i + 1,
          pageTotal: total,
          pageFilename: p.filename,
        });
      });
    }
    return project;
  },

  getPageImageUrl: (projectId: string, pageId: string) => getBlobUrl(`img:${projectId}:${pageId}`),
  setProtectedProjectId: (projectId: string | null) => {
    protectedProjectId = projectId;
    evictBlobCacheIfNeeded();
  },
  async getPageImageUrlsBatch(
    projectId: string,
    pageIds: string[],
    chunkSize = 6
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const step = Math.max(1, chunkSize);
    for (let i = 0; i < pageIds.length; i += step) {
      const slice = pageIds.slice(i, i + step);
      const entries = await Promise.all(
        slice.map(async (pid) => {
          const url = await getBlobUrl(`img:${projectId}:${pid}`);
          return [pid, url] as const;
        })
      );
      for (const [pid, url] of entries) {
        if (url) out[pid] = url;
      }
    }
    return out;
  },
  getPageMusicXmlUrl: (projectId: string, pageId: string) =>
    getBlobUrl(`xml:${projectId}:${pageId}`),
  getPageMidiUrl: (projectId: string, pageId: string) => getBlobUrl(`mid:${projectId}:${pageId}`),
  getMergedMusicXmlUrl: (projectId: string) => getBlobUrl(`merged_xml:${projectId}`),
  getMergedMidiUrl: (projectId: string) => getBlobUrl(`merged_mid:${projectId}`),

  async getPageImageBlob(projectId: string, pageId: string): Promise<Blob | null> {
    return (await idbGet<Blob>(STORE_BLOBS, `img:${projectId}:${pageId}`)) ?? null;
  },

  async replacePageImage(projectId: string, pageId: string, newBlob: Blob): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');
    const page = project.pages.find((p) => p.id === pageId);
    if (!page) throw new Error('Seite nicht gefunden.');

    const key = `img:${projectId}:${pageId}`;
    const origKey = `orig_img:${projectId}:${pageId}`;
    const existingOrig = await idbGet<Blob>(STORE_BLOBS, origKey);
    if (!existingOrig) {
      const prevBlob = await idbGet<Blob>(STORE_BLOBS, key);
      if (prevBlob) {
        await idbPut(STORE_BLOBS, prevBlob, origKey);
      }
    }

    invalidateBlobUrl(key);
    await idbPut(STORE_BLOBS, newBlob, key);

    try {
      const bmp = await createImageBitmap(newBlob);
      page.width = bmp.width;
      page.height = bmp.height;
      bmp.close();
    } catch {
      // ignore dimension update failure
    }
    project.updated_at = new Date().toISOString();
    await idbPut(STORE_PROJECTS, project);
    return project;
  },

  async hasOriginalPageBackup(projectId: string, pageId: string): Promise<boolean> {
    return !!(await idbGet<Blob>(STORE_BLOBS, `orig_img:${projectId}:${pageId}`));
  },

  async restoreOriginalPageImage(projectId: string, pageId: string): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');
    const page = project.pages.find((p) => p.id === pageId);
    if (!page) throw new Error('Seite nicht gefunden.');

    const origKey = `orig_img:${projectId}:${pageId}`;
    const origBlob = await idbGet<Blob>(STORE_BLOBS, origKey);
    if (!origBlob) throw new Error('Kein Originalbild-Backup vorhanden.');

    const key = `img:${projectId}:${pageId}`;
    invalidateBlobUrl(key);
    await idbPut(STORE_BLOBS, origBlob, key);
    await idbDelete(STORE_BLOBS, origKey);

    try {
      const bmp = await createImageBitmap(origBlob);
      page.width = bmp.width;
      page.height = bmp.height;
      bmp.close();
    } catch {
      // ignore
    }
    project.updated_at = new Date().toISOString();
    await idbPut(STORE_PROJECTS, project);
    return project;
  },

  async getMergedMusicXmlText(projectId: string): Promise<string | null> {
    const blob = await idbGet<Blob>(STORE_BLOBS, `merged_xml:${projectId}`);
    return blob ? await blob.text() : null;
  },

  async updateProjectMusicXml(projectId: string, xmlText: string): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');

    const mXmlKey = `merged_xml:${projectId}`;
    const mMidKey = `merged_mid:${projectId}`;
    invalidateBlobUrl(mXmlKey);
    invalidateBlobUrl(mMidKey);

    const xmlBlob = new Blob([xmlText], { type: 'application/vnd.recordare.musicxml+xml' });
    await idbPut(STORE_BLOBS, xmlBlob, mXmlKey);

    if (project.pages.length === 1) {
      const pXmlKey = `xml:${projectId}:${project.pages[0].id}`;
      invalidateBlobUrl(pXmlKey);
      await idbPut(STORE_BLOBS, xmlBlob, pXmlKey);
    }

    const midiBlob = await musicXmlToMidiInBrowser(xmlText);
    if (midiBlob) {
      await idbPut(STORE_BLOBS, midiBlob, mMidKey);
    }

    const stats = analyzeMusicXmlString(xmlText);
    project.has_merged_musicxml = true;
    project.has_merged_midi = !!midiBlob;
    project.total_measures = stats.measureCount;
    project.total_notes = stats.noteCount;
    project.updated_at = new Date().toISOString();
    await idbPut(STORE_PROJECTS, project);
    return project;
  },

  async importMusicXmlText(
    xmlText: string,
    meta: { name: string; artist?: string; genre?: string; tags?: string[] }
  ): Promise<ProjectInfo> {
    const proj = await this.createProject(meta.name, {
      artist: meta.artist,
      genre: meta.genre,
      tags: meta.tags,
      source_type: 'import',
    });
    return this.updateProjectMusicXml(proj.id, xmlText);
  },

  async importProjectPagesFromDataUrls(
    projectId: string,
    pages: Array<{ filename: string; dataUrl: string }>
  ): Promise<ProjectInfo> {
    const project = await idbGet<ProjectInfo>(STORE_PROJECTS, projectId);
    if (!project) throw new Error('Projekt nicht gefunden.');

    for (const p of pages) {
      try {
        const res = await fetch(p.dataUrl);
        const blob = await res.blob();
        const pageId = uid(8);
        await idbPut(STORE_BLOBS, blob, `img:${projectId}:${pageId}`);
        let width = 0;
        let height = 0;
        try {
          const bmp = await createImageBitmap(blob);
          width = bmp.width;
          height = bmp.height;
          bmp.close();
        } catch {
          // ignore
        }
        project.pages.push({
          id: pageId,
          filename: p.filename || `Seite_${project.pages.length + 1}.jpg`,
          order: project.pages.length,
          status: project.has_merged_musicxml ? 'done' : 'pending',
          engine_used: null,
          error_message: null,
          duration_sec: null,
          note_count: 0,
          measure_count: 0,
          has_musicxml: false,
          has_midi: false,
          width,
          height,
          created_at: new Date().toISOString().slice(0, 19),
        });
      } catch {
        // skip unreadable archived page
      }
    }

    project.updated_at = new Date().toISOString();
    await idbPut(STORE_PROJECTS, project);
    return project;
  },

  async cloneSelectedPagesAsNewProject(
    sourceProjectId: string,
    pageIds: string[],
    newName: string
  ): Promise<ProjectInfo> {
    const src = await idbGet<ProjectInfo>(STORE_PROJECTS, sourceProjectId);
    if (!src) throw new Error('Quellprojekt nicht gefunden.');
    const wanted = new Set(pageIds);
    const chosen = src.pages.filter((p) => wanted.has(p.id));
    if (chosen.length === 0) throw new Error('Keine Seiten ausgewählt.');

    const created = await this.createProject(newName, {
      artist: src.artist,
      genre: src.genre,
      tags: [...src.tags],
      source_type: 'scan',
    });

    for (const p of chosen) {
      const blob = await idbGet<Blob>(STORE_BLOBS, `img:${sourceProjectId}:${p.id}`);
      if (!blob) continue;
      const newPageId = uid(8);
      await idbPut(STORE_BLOBS, blob, `img:${created.id}:${newPageId}`);
      created.pages.push({
        id: newPageId,
        filename: p.filename,
        order: created.pages.length,
        status: 'pending',
        engine_used: null,
        error_message: null,
        duration_sec: null,
        note_count: 0,
        measure_count: 0,
        has_musicxml: false,
        has_midi: false,
        width: p.width,
        height: p.height,
        created_at: new Date().toISOString().slice(0, 19),
      });
    }

    created.updated_at = new Date().toISOString();
    await idbPut(STORE_PROJECTS, created);
    return created;
  },
};
