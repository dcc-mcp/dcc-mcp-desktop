export type ComposerSlashCommandId =
  | 'status'
  | 'fast'
  | 'persistent'
  | 'compact'
  | 'new'
  | 'tour'
  | 'whats-new';

export interface ComposerSlashCommandDef {
  id: ComposerSlashCommandId;
  command: string;
  title: string;
  description: string;
  aliases: string[];
  active?: boolean;
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

export interface MatchedSlashCommand {
  item: ComposerSlashCommandDef;
  score: number;
  titleSegments: HighlightSegment[];
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const q = query.trim().toLowerCase();
  if (!q) return [{ text, matched: false }];
  const idx = text.toLowerCase().indexOf(q);
  if (idx < 0) return [{ text, matched: false }];
  const segments: HighlightSegment[] = [];
  if (idx > 0) segments.push({ text: text.slice(0, idx), matched: false });
  segments.push({ text: text.slice(idx, idx + q.length), matched: true });
  if (idx + q.length < text.length) {
    segments.push({ text: text.slice(idx + q.length), matched: false });
  }
  return segments;
}

/**
 * Matches composer slash commands by slug, localized title, aliases, or description.
 * Typing `/st` matches `/status`, `/fast` (alias/substring), and `/persistent` ("Persi[st]ent")
 * in canonical priority order.
 */
export function filterSlashCommands(
  query: string,
  commands: readonly ComposerSlashCommandDef[],
): MatchedSlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return commands.map((item, idx) => ({
      item,
      score: 100 - idx,
      titleSegments: [{ text: item.title, matched: false }],
    }));
  }

  const results: MatchedSlashCommand[] = [];
  for (let idx = 0; idx < commands.length; idx += 1) {
    const item = commands[idx]!;
    const cmd = item.command.toLowerCase();
    const title = item.title.toLowerCase();
    const desc = item.description.toLowerCase();
    const aliasHit = item.aliases.some((a) => a.toLowerCase().includes(q));

    let score = 0;
    if (cmd === q) score = 120;
    else if (cmd.startsWith(q)) score = 100;
    else if (title.startsWith(q)) score = 95;
    else if (cmd.includes(q)) score = 85;
    else if (title.includes(q)) score = 80;
    else if (aliasHit) score = 70;
    else if (desc.includes(q)) score = 50;

    if (score > 0) {
      results.push({
        item,
        score: score - idx * 0.01,
        titleSegments: splitHighlightSegments(item.title, q),
      });
    }
  }

  return results.sort((a, b) => b.score - a.score);
}

const DIRECT_COMMAND_MAP: Record<string, ComposerSlashCommandId> = {
  '/status': 'status',
  '/st': 'status',
  '/fast': 'fast',
  '/speed': 'fast',
  '/persistent': 'persistent',
  '/goal': 'persistent',
  '/continuous': 'persistent',
  '/compact': 'compact',
  '/new': 'new',
  '/tour': 'tour',
  '/whats-new': 'whats-new',
  '/whatsnew': 'whats-new',
};

/**
 * Resolves a bare slash command submitted directly via Enter so commands like `/status`,
 * `/fast`, or `/persistent` execute locally instead of posting raw slash text to the chat log.
 */
export function matchExactSlashCommand(rawText: string): ComposerSlashCommandId | null {
  const normalized = rawText.trim().toLowerCase();
  return DIRECT_COMMAND_MAP[normalized] ?? null;
}
