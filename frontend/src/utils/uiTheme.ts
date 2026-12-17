export type UiThemeMode =
  | 'obsidian'
  | 'concert'
  | 'royal'
  | 'crimson'
  | 'midnight'
  | 'forest'
  | 'daylight'
  | 'mint'
  | 'lavender'
  | 'sand'
  | 'rose'
  | 'sky_pastel'
  | 'peach';

export type UiAccentId = 'emerald' | 'gold' | 'sky' | 'violet' | 'coral';
export type UiLanguage = 'de' | 'en';

export interface ThemeMeta {
  id: UiThemeMode;
  labelDe: string;
  labelEn: string;
  tone: 'dark' | 'light';
  defaultAccentHex: string;
}

export const THEME_CATALOG: ThemeMeta[] = [
  { id: 'obsidian', labelDe: 'Obsidian Studio', labelEn: 'Obsidian Studio', tone: 'dark', defaultAccentHex: '#34d399' },
  { id: 'concert', labelDe: 'Konzertsaal Warm', labelEn: 'Concert Hall', tone: 'dark', defaultAccentHex: '#d4a259' },
  { id: 'royal', labelDe: 'Royal Metallic', labelEn: 'Royal Metallic', tone: 'dark', defaultAccentHex: '#38bdf8' },
  { id: 'crimson', labelDe: 'Samt & Rubin', labelEn: 'Velvet Crimson', tone: 'dark', defaultAccentHex: '#fb7185' },
  { id: 'midnight', labelDe: 'Mitternacht Violett', labelEn: 'Midnight Violet', tone: 'dark', defaultAccentHex: '#a78bfa' },
  { id: 'forest', labelDe: 'Tannengrün & Gold', labelEn: 'Deep Forest', tone: 'dark', defaultAccentHex: '#10b981' },
  { id: 'daylight', labelDe: 'Daylight Klar', labelEn: 'Daylight Clear', tone: 'light', defaultAccentHex: '#2563eb' },
  { id: 'mint', labelDe: 'Pastell Mint', labelEn: 'Pastel Mint', tone: 'light', defaultAccentHex: '#059669' },
  { id: 'lavender', labelDe: 'Pastell Lavendel', labelEn: 'Pastel Lavender', tone: 'light', defaultAccentHex: '#7c3aed' },
  { id: 'sand', labelDe: 'Warm Sand', labelEn: 'Warm Sand', tone: 'light', defaultAccentHex: '#b45309' },
  { id: 'rose', labelDe: 'Zartrosé', labelEn: 'Soft Rose', tone: 'light', defaultAccentHex: '#e11d48' },
  { id: 'sky_pastel', labelDe: 'Eisblau Pastell', labelEn: 'Pastel Ice', tone: 'light', defaultAccentHex: '#0284c7' },
  { id: 'peach', labelDe: 'Aprikot Pastell', labelEn: 'Pastel Peach', tone: 'light', defaultAccentHex: '#ea580c' },
];

export const ACCENT_PRESETS: Array<{ id: UiAccentId; hex: string; labelDe: string; labelEn: string }> = [
  { id: 'emerald', hex: '#34d399', labelDe: 'Smaragd', labelEn: 'Emerald' },
  { id: 'gold', hex: '#d4a259', labelDe: 'Messing', labelEn: 'Gold' },
  { id: 'sky', hex: '#38bdf8', labelDe: 'Himmelblau', labelEn: 'Sky' },
  { id: 'violet', hex: '#a78bfa', labelDe: 'Violett', labelEn: 'Violet' },
  { id: 'coral', hex: '#fb7185', labelDe: 'Koralle', labelEn: 'Coral' },
];

const LEGACY_ACCENT_HEX: Record<UiAccentId, string> = {
  emerald: '#34d399',
  gold: '#d4a259',
  sky: '#38bdf8',
  violet: '#a78bfa',
  coral: '#fb7185',
};

export interface UiPreferences {
  theme: UiThemeMode;
  accent: UiAccentId;
  accentHex: string;
  invertSheet: boolean;
  lang: UiLanguage;
}

export const DEFAULT_UI_PREFS: UiPreferences = {
  theme: 'obsidian',
  accent: 'emerald',
  accentHex: '#34d399',
  invertSheet: false,
  lang: 'de',
};

const ALL_THEMES = new Set<UiThemeMode>(THEME_CATALOG.map((t) => t.id));

export function getThemeMeta(theme: UiThemeMode): ThemeMeta {
  return THEME_CATALOG.find((t) => t.id === theme) ?? THEME_CATALOG[0];
}

export function isLightTheme(theme: UiThemeMode): boolean {
  return getThemeMeta(theme).tone === 'light';
}

function isValidHex(hex: string | undefined): hex is string {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex);
}

function computeContrastColor(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.56 ? '#0b0f14' : '#ffffff';
}

const UI_PREFS_KEY = 'musiscan_ui_prefs_v1';

export function loadUiPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(UI_PREFS_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    const theme = parsed.theme && ALL_THEMES.has(parsed.theme) ? parsed.theme : DEFAULT_UI_PREFS.theme;
    const accent: UiAccentId =
      parsed.accent === 'gold' ||
      parsed.accent === 'sky' ||
      parsed.accent === 'violet' ||
      parsed.accent === 'coral' ||
      parsed.accent === 'emerald'
        ? parsed.accent
        : DEFAULT_UI_PREFS.accent;
    const accentHex = isValidHex(parsed.accentHex)
      ? parsed.accentHex
      : LEGACY_ACCENT_HEX[accent] || getThemeMeta(theme).defaultAccentHex;
    return {
      theme,
      accent,
      accentHex,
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
  const hex = isValidHex(prefs.accentHex) ? prefs.accentHex : getThemeMeta(prefs.theme).defaultAccentHex;
  root.dataset.theme = prefs.theme;
  root.dataset.themeTone = isLightTheme(prefs.theme) ? 'light' : 'dark';
  root.dataset.accent = prefs.accent;
  root.dataset.invertSheet = prefs.invertSheet ? '1' : '0';
  root.style.setProperty('--sky', hex);
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-contrast', computeContrastColor(hex));
  root.style.setProperty('--accent-soft', `color-mix(in srgb, ${hex} 18%, transparent)`);
  root.lang = prefs.lang;
}
