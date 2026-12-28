import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, ChevronDown, ClipboardCheck, ImageOff, Lightbulb, ListChecks, ScanSearch } from 'lucide-react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useHomePreferences, visibleItems, type HomeItem } from './homePreferences';
import { withSuggestion } from './homeSuggestions';
import { isNewChat } from './useChatLayout';

const shortcutIcons = { reference: Box, inspect: ScanSearch, plan: ListChecks, review: ClipboardCheck };

function WorkflowPreview({ id }: { id: HomeItem }) {
  const [unavailable, setUnavailable] = useState(false);
  return <span className="dcc-workflow-preview" aria-hidden>
    {unavailable ? <ImageOff size={18} /> :
      <img src={`/workflows/${id}.svg`} alt="" width={256} height={112} loading="lazy" decoding="async"
        onError={() => setUnavailable(true)} />}
  </span>;
}

/** Local, first-party prompt templates. Selecting one only edits the current New Chat draft. */
export function HomeActions() {
  const { t } = useTranslation();
  const preferences = useHomePreferences();
  const regionId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const threadId = useWorkbenchStore(state => state.activeThreadId);
  const shortcuts = visibleItems(preferences.shortcuts);
  const workflows = visibleItems(preferences.gallery);
  function prepare(id: HomeItem) {
    const state = useWorkbenchStore.getState();
    if (state.railView !== 'home' || state.activeThreadId !== threadId || !isNewChat(state)) return;
    const existing = id === 'plan' || id === 'inspect' || id === 'review';
    const prompt = t((existing ? 'homeIdeas.' : 'chatLayout.') + id + 'Draft');
    const draft = withSuggestion(state.composerText, prompt);
    if (draft !== state.composerText) state.setComposerText(draft);
    setExpanded(false);
    globalThis.document?.querySelector<HTMLTextAreaElement>('.dcc-chat-pane .dcc-composer-box textarea')
      ?.focus({ preventScroll: true });
  }
  if (!shortcuts.length && !workflows.length) return null;
  return (
    <div className="dcc-home-actions mx-auto flex w-full min-w-0 flex-col gap-4"
      onKeyDown={event => {
        if (!expanded || event.key !== 'Escape' || event.defaultPrevented ||
            event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        toggle.current?.focus({ preventScroll: true });
      }}>
      <section aria-label={t('chatLayout.shortcuts')} className="dcc-home-shortcuts">
        {shortcuts.map(id => {
          const Icon = shortcutIcons[id as keyof typeof shortcutIcons];
          const label = t('chatLayout.' + id);
          return <button key={id} type="button" data-home-shortcut={id} onClick={() => prepare(id)}
            aria-label={label} title={label}>
            <Icon aria-hidden size={16} />
            <span className="min-w-0 truncate">{label}</span>
          </button>;
        })}
        {workflows.length > 0 && <button ref={toggle} type="button" data-testid="home-inspiration"
          aria-expanded={expanded} aria-controls={regionId} aria-label={t('homeIdeas.discover')}
          title={t('chatLayout.gallery')} onClick={() => setExpanded(value => !value)}>
          <Lightbulb aria-hidden size={16} />
          <span className="min-w-0 truncate">{t('homeIdeas.discover')}</span>
          <ChevronDown aria-hidden size={13} />
        </button>}
      </section>
      {workflows.length > 0 && (
        <section id={regionId} hidden={!expanded} aria-label={t('chatLayout.gallery')} className="dcc-workflow-gallery">
          {workflows.map(id => (
            <button key={id} type="button" data-home-workflow={id} onClick={() => prepare(id)}
              className="min-w-0 rounded-xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-left hover:border-[var(--dcc-border-strong)]">
              <WorkflowPreview id={id} />
              <span className="block min-w-0 space-y-1 px-3 py-2">
                <span className="block truncate text-sm font-medium">{t('chatLayout.' + id)}</span>
                <span className="block text-xs leading-4 text-[var(--dcc-secondary)]">{t('chatLayout.' + id + 'Output')}</span>
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
