import i18n, { type Resource } from 'i18next';
import { initReactI18next } from 'react-i18next';

export interface LocaleMeta {
  code: string;
  nativeName: string;
  shortLabel: string;
  bcp47: string;
}

interface RawLocaleModule {
  default?: Record<string, unknown> & { _meta?: Partial<LocaleMeta> };
  _meta?: Partial<LocaleMeta>;
}

const STORAGE_KEY = 'dcc_buddy_locale_v1';
/**
 * English is the source language. A machine with no saved choice and an
 * unrecognised system locale gets English, not Chinese, so the UI never opens
 * in a language the person did not ask for.
 */
export const DEFAULT_LOCALE = 'en-US';
export const FALLBACK_LOCALE = 'en-US';

// Automatically discover every JSON locale catalog placed under src/locales/*.json.
// Adding a new file (e.g. src/locales/ko-KR.json or src/locales/de-DE.json) via CI/LLM
// translation requires zero code changes.
const localeModules = import.meta.glob<RawLocaleModule>('../locales/*.json', {
  eager: true,
});

const resources: Resource = {};
const discoveredLocales: LocaleMeta[] = [];

for (const [filePath, mod] of Object.entries(localeModules)) {
  const fileName = filePath.split('/').pop() ?? '';
  const code = fileName.replace(/\.json$/i, '');
  if (!code) continue;

  const catalog = (mod.default ?? mod) as Record<string, unknown>;
  const rawMeta = (catalog._meta ?? {}) as Partial<LocaleMeta>;

  resources[code] = { translation: catalog };
  discoveredLocales.push({
    code,
    nativeName: rawMeta.nativeName ?? code,
    shortLabel: rawMeta.shortLabel ?? code.split('-')[0].toUpperCase(),
    bcp47: rawMeta.bcp47 ?? code,
  });
}

// Keep deterministic order: zh-CN, en-US, ja-JP first, then any newly translated locales alphabetically
const PRIORITY = ['zh-CN', 'en-US', 'ja-JP'];
discoveredLocales.sort((a, b) => {
  const ia = PRIORITY.indexOf(a.code);
  const ib = PRIORITY.indexOf(b.code);
  if (ia !== -1 && ib !== -1) return ia - ib;
  if (ia !== -1) return -1;
  if (ib !== -1) return 1;
  return a.code.localeCompare(b.code);
});

export function normalizeLocaleCode(raw?: string | null): string {
  if (!raw) return DEFAULT_LOCALE;
  if (resources[raw]) return raw;
  const lower = raw.toLowerCase();
  const match = discoveredLocales.find(
    (item) =>
      item.code.toLowerCase() === lower ||
      item.code.toLowerCase().startsWith(`${lower}-`) ||
      lower.startsWith(`${item.code.split('-')[0].toLowerCase()}`),
  );
  return match?.code ?? DEFAULT_LOCALE;
}

/** The system locale before any user choice, for the "follow system" option. */
export function systemLocale(): string {
  if (typeof navigator !== 'undefined' && navigator.language) {
    return normalizeLocaleCode(navigator.language);
  }
  return DEFAULT_LOCALE;
}

function detectInitialLocale(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return normalizeLocaleCode(saved);
  } catch {
    // Ignore storage access errors
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return normalizeLocaleCode(navigator.language);
  }
  return DEFAULT_LOCALE;
}

export function getAvailableLocales(): LocaleMeta[] {
  return discoveredLocales;
}

export function getLocaleMeta(code: string): LocaleMeta {
  const normalized = normalizeLocaleCode(code);
  return (
    discoveredLocales.find((l) => l.code === normalized) ?? {
      code: normalized,
      nativeName: normalized,
      shortLabel: normalized.slice(0, 2).toUpperCase(),
      bcp47: normalized,
    }
  );
}

const initialLocale = detectInitialLocale();

void i18n.use(initReactI18next).init({
  resources,
  lng: initialLocale,
  fallbackLng: [FALLBACK_LOCALE, DEFAULT_LOCALE],
  interpolation: {
    escapeValue: false,
  },
});

if (typeof document !== 'undefined') {
  document.documentElement.lang = initialLocale;
}

export async function setAppLocale(code: string): Promise<string> {
  const normalized = normalizeLocaleCode(code);
  await i18n.changeLanguage(normalized);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = normalized;
  }
  try {
    localStorage.setItem(STORAGE_KEY, normalized);
  } catch {
    // Ignore storage errors
  }
  return normalized;
}

export default i18n;
