import type {
  EngineMode,
  LibraryTaxonomy,
  ProjectInfo,
  SourceType,
  SystemCapabilities,
} from './types';

const STORAGE_KEY = 'musiscan_backend_url';

export function getBackendOrigin(): string {
  try {
    return (localStorage.getItem(STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setBackendOrigin(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

function apiBase(): string {
  const origin = getBackendOrigin();
  return origin ? `${origin}/api` : '/api';
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase()}${url}`, init);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.detail) detail = data.detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getCapabilities(): Promise<SystemCapabilities> {
    return request('/system/capabilities');
  },

  getTaxonomy(): Promise<LibraryTaxonomy> {
    return request('/library/taxonomy');
  },

  listProjects(): Promise<ProjectInfo[]> {
    return request('/projects');
  },

  createProject(
    name: string,
    extra?: { artist?: string; genre?: string; tags?: string[]; source_type?: SourceType }
  ): Promise<ProjectInfo> {
    return request('/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, ...extra }),
    });
  },

  getProject(projectId: string): Promise<ProjectInfo> {
    return request(`/projects/${projectId}`);
  },

  updateProject(
    projectId: string,
    payload: {
      name?: string;
      artist?: string;
      genre?: string;
      tags?: string[];
      page_order?: string[];
    }
  ): Promise<ProjectInfo> {
    return request(`/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  deleteProject(projectId: string): Promise<{ deleted: boolean }> {
    return request(`/projects/${projectId}`, { method: 'DELETE' });
  },

  async uploadPages(projectId: string, files: File[]): Promise<ProjectInfo> {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f);
    }
    return request(`/projects/${projectId}/pages`, {
      method: 'POST',
      body: form,
    });
  },

  async importScore(projectId: string, file: File): Promise<ProjectInfo> {
    const form = new FormData();
    form.append('file', file);
    return request(`/projects/${projectId}/import-score`, {
      method: 'POST',
      body: form,
    });
  },

  deletePage(projectId: string, pageId: string): Promise<ProjectInfo> {
    return request(`/projects/${projectId}/pages/${pageId}`, {
      method: 'DELETE',
    });
  },

  recognizePage(
    projectId: string,
    pageId: string,
    engine: EngineMode
  ): Promise<ProjectInfo> {
    return request(`/projects/${projectId}/pages/${pageId}/recognize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine, force: true }),
    });
  },

  recognizeProject(
    projectId: string,
    engine: EngineMode,
    force = false
  ): Promise<ProjectInfo> {
    return request(`/projects/${projectId}/recognize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine, force }),
    });
  },

  pageImageUrl(projectId: string, pageId: string): string {
    return `${apiBase()}/projects/${projectId}/pages/${pageId}/image`;
  },

  pageMusicXmlUrl(projectId: string, pageId: string): string {
    return `${apiBase()}/projects/${projectId}/pages/${pageId}/musicxml`;
  },

  pageMidiUrl(projectId: string, pageId: string): string {
    return `${apiBase()}/projects/${projectId}/pages/${pageId}/midi`;
  },

  mergedMusicXmlUrl(projectId: string): string {
    return `${apiBase()}/projects/${projectId}/export/musicxml`;
  },

  mergedMidiUrl(projectId: string): string {
    return `${apiBase()}/projects/${projectId}/export/midi`;
  },

  async fetchText(url: string): Promise<string> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Fehler beim Laden (${res.status})`);
    return res.text();
  },

  async fetchArrayBuffer(url: string): Promise<ArrayBuffer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Fehler beim Laden (${res.status})`);
    return res.arrayBuffer();
  },
};
