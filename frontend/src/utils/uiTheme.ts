export type UiThemeMode = 'obsidian' | 'concert' | 'daylight';
export type UiAccentId = 'emerald' | 'gold' | 'sky' | 'violet' | 'coral';

export interface UiPreferences {
  theme: UiThemeMode;
  accent: UiAccentId;
  invertSheet: boolean;
}

export const DEFAULT_UI_PREFS: UiPreferences = {
  theme: 'obsidian',
  accent: 'emerald',
  invertSheet: false,
};

const UI_PREFS_KEY = 'musiscan_ui_prefs_v1';

export function loadUiPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    return {
      theme:
        parsed.theme === 'concert' || parsed.theme === 'daylight' || parsed.theme === 'obsidian'
          ? parsed.theme
          : DEFAULT_UI_PREFS.theme,
      accent:
        parsed.accent === 'gold' ||
        parsed.accent === 'sky' ||
        parsed.accent === 'violet' ||
        parsed.accent === 'coral' ||
        parsed.accent === 'emerald'
          ? parsed.accent
          : DEFAULT_UI_PREFS.accent,
      invertSheet: !!parsed.invertSheet,
    };
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }
}

export function saveUiPreferences(prefs: UiPreferences): void {
  try {
    localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function applyUiPreferences(prefs: UiPreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.accent = prefs.accent;
  root.dataset.invertSheet = prefs.invertSheet ? '1' : '0';
}
