// Release notes are untrusted display text, never URLs, HTML, or command arguments.
const NOTE_LANGUAGES = ['en-US', 'zh-CN', 'ja-JP'] as const;
type NoteLanguage = (typeof NOTE_LANGUAGES)[number];
const MAX_NOTE_BYTES = 16 * 1024;
const MAX_LINES = 256;

export interface SelectedNotes {
  text: string;
  language?: NoteLanguage;
  fallback: boolean;
  truncated: boolean;
}

export function boundedNote(value: unknown) {
  if (typeof value !== 'string' || !value) return null;
  const buffer = new Uint8Array(MAX_NOTE_BYTES);
  // encodeInto stops at a whole code point and never allocates an oversized copy.
  const { read, written } = new TextEncoder().encodeInto(value, buffer);
  const lines = new TextDecoder().decode(buffer.subarray(0, written)).trim().split(/\r\n?|\n/);
  const text = lines.slice(0, MAX_LINES).join('\n');
  return text ? { text, truncated: read < value.length || lines.length > MAX_LINES } : null;
}

export function selectReleaseNotes(
  requestedLanguage: string,
  localized: Partial<Record<NoteLanguage, string>> | null | undefined,
  legacy: string | null | undefined,
): SelectedNotes {
  let requested: Intl.Locale | undefined;
  try {
    requested = new Intl.Locale(requestedLanguage);
  } catch {
    // An unknown app language may still display an explicitly marked English fallback.
  }
  const exact = NOTE_LANGUAGES.find((language) => language === requested?.baseName);
  const compatible = NOTE_LANGUAGES.find((language) => {
    const locale = new Intl.Locale(language);
    // Do not treat e.g. zh-TW or zh-Hant as Simplified Chinese.
    return locale.language === requested?.language && locale.maximize().script === requested.maximize().script;
  });
  for (const language of new Set([exact, compatible, 'en-US' as const])) {
    if (!language) continue;
    const note = boundedNote(localized?.[language]);
    if (note) return { ...note, language, fallback: language !== exact };
  }
  const original = boundedNote(legacy);
  return original
    ? { ...original, fallback: true }
    : { text: '', truncated: false, fallback: false };
}
