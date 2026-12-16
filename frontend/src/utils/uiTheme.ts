export type UiThemeMode =
  | 'obsidian'
  | 'concert'
  | 'royal'
  | 'daylight'
  | 'mint'
  | 'lavender'
  | 'sand'
  | 'rose';

export type UiAccentId = 'emerald' | 'gold' | 'sky' | 'violet' | 'coral';
export type UiLanguage = 'de' | 'en';

export interface UiPreferences {
  theme: UiThemeMode;
  accent: UiAccentId;
  invertSheet: boolean;
  lang: UiLanguage;
}

export const DEFAULT_UI_PREFS: UiPreferences = {
  theme: 'obsidian',
  accent: 'emerald',
  invertSheet: false,
  lang: 'de',
};

const DARK_THEMES = new Set<UiThemeMode>(['obsidian', 'concert', 'royal']);
const ALL_THEMES = new Set<UiThemeMode>([
  'obsidian',
  'concert',
  'royal',
  'daylight',
  'mint',
  'lavender',
  'sand',
  'rose',
]);

export function isLightTheme(theme: UiThemeMode): boolean {
  return !DARK_THEMES.has(theme);
}

const UI_PREFS_KEY = 'musiscan_ui_prefs_v1';

export function loadUiPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    return {
      theme:
        parsed.theme && ALL_THEMES.has(parsed.theme)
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
      lang: parsed.lang === 'en' ? 'en' : 'de',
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
  root.dataset.themeTone = isLightTheme(prefs.theme) ? 'light' : 'dark';
  root.dataset.accent = prefs.accent;
  root.dataset.invertSheet = prefs.invertSheet ? '1' : '0';
  root.lang = prefs.lang;
}
