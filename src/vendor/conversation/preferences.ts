import type { TranscriptBlock } from './transcript-types.js';

/** A closed, display-only projection. No routing, credentials, projects or grants. */
export interface ConversationPreferences {
  version: 1;
  chatFont: 'codex-sans' | 'antigravity-sans' | 'crisp-medium';
  theme: 'light' | 'dark';
  reasoningDisplayMode: 'hidden' | 'minimal' | 'steps_only' | 'expanded';
  dictationLocale?: 'zh-CN' | 'en-US';
}

export type ActivityDisplay = ConversationPreferences['reasoningDisplayMode'];

export function conversationPreferences(value: unknown): ConversationPreferences | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { version, chatFont, theme, reasoningDisplayMode, dictationLocale } = value as Record<string, unknown>;
  if (version !== 1 || (theme !== 'dark' && theme !== 'light') ||
      (chatFont !== 'codex-sans' && chatFont !== 'antigravity-sans' && chatFont !== 'crisp-medium') ||
      (reasoningDisplayMode !== 'hidden' && reasoningDisplayMode !== 'minimal' &&
       reasoningDisplayMode !== 'steps_only' && reasoningDisplayMode !== 'expanded')) return;
  const result: ConversationPreferences = { version, chatFont, theme, reasoningDisplayMode };
  if (dictationLocale === undefined) return result;
  if (dictationLocale === 'zh-CN' || dictationLocale === 'en-US') return {...result, dictationLocale};
}

export function workbenchPreferences({
  chatFont, theme, reasoningDisplayMode, locale,
}: Pick<ConversationPreferences, 'chatFont' | 'theme' | 'reasoningDisplayMode'> & {locale: string}) {
  const language = typeof locale === 'string' ? locale.toLowerCase().split(/[-_]/)[0] : '';
  const dictationLocale = language === 'zh' ? 'zh-CN' : language === 'en' ? 'en-US' : undefined;
  return conversationPreferences({ version: 1, chatFont, theme, reasoningDisplayMode, dictationLocale });
}

/** Filter only already-public activity. Keep code, text, images and their order untouched. */
export function displayedBlocks(blocks: readonly TranscriptBlock[] | undefined, display?: ActivityDisplay) {
  if (!blocks || !display || display === 'expanded') return blocks;
  const visible = blocks.filter(block => block.kind !== 'activity' ||
    (display !== 'hidden' && block.detail.kind !== 'summary'));
  return visible.length === blocks.length ? blocks : visible;
}
