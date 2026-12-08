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

function boundedNote(value: unknown) {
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

export type NoteBlock = { kind: 'paragraph' | 'heading'; text: string }
  | { kind: 'ul' | 'ol'; items: string[] };

// An intentionally flat Markdown subset bounds both parse depth and DOM depth.
// Unsupported syntax is inert text; a deeply nested remote document cannot create nested UI.
export function noteBlocks(text: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const line of text.split('\n')) {
    const value = line.trim();
    if (!value) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(value);
    const item = /^([-*+]|\d{1,6}[.)])\s+(.+)$/.exec(value);
    if (heading) {
      blocks.push({ kind: 'heading', text: heading[1] });
    } else if (item) {
      const kind = /^\d/.test(item[1]) ? 'ol' : 'ul';
      const previous = blocks[blocks.length - 1];
      if (previous?.kind === kind) previous.items.push(item[2]);
      else blocks.push({ kind, items: [item[2]] });
    } else {
      blocks.push({ kind: 'paragraph', text: value });
    }
  }
  return blocks;
}

// Handle the small inline forms used by release-please, keeping only link/image labels.
// Everything returned here will become a React text child (including any HTML-looking text).
export function inlineParts(line: string) {
  const pattern = /!?\[([^\[\]]{0,256})\]\([^()\s]{1,1024}\)|\*\*([^*]{1,512})\*\*|`([^`]{1,512})`|\*([^*]{1,512})\*/g;
  const parts: { kind: 'text' | 'strong' | 'code' | 'em'; text: string }[] = [];
  let cursor = 0;
  for (const match of line.matchAll(pattern)) {
    if (match.index > cursor) parts.push({ kind: 'text', text: line.slice(cursor, match.index) });
    parts.push({
      kind: match[2] ? 'strong' : match[3] ? 'code' : match[4] ? 'em' : 'text',
      text: match[1] ?? match[2] ?? match[3] ?? match[4],
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < line.length) parts.push({ kind: 'text', text: line.slice(cursor) });
  return parts;
}
