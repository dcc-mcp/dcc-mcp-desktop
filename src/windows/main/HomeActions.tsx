import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImageOff, Zap } from 'lucide-react';
import { FocusShortcuts, type FocusShortcut } from '../../vendor/conversation/FocusChat.js';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useHomePreferences, visibleItems, type HomeItem } from './homePreferences';
import { homeDraftKey } from './homeSuggestions';
import { captureHomePromptScope, homePromptScope } from './homePromptScope';
import { applyPromptCardIntent } from '../../lib/promptCardIntent';
import { isNewChat } from './useChatLayout';
import { useSkillLabels } from './stageSkills/labels.js';
import type { StageAction } from './stageSkills/rules.js';
import { StageShortcuts } from './stageSkills/StageShortcuts.js';
import { useStageActions } from './stageSkills/workbench.js';

function WorkflowPreview({ id }: { id: HomeItem }) {
  const [unavailable, setUnavailable] = useState(false);
  return <span className="dcc-workflow-preview" aria-hidden>
    {unavailable ? <ImageOff size={18} /> :
      <img src={`/workflows/${id}.svg`} alt="" width={256} height={112} loading="lazy" decoding="async"
        onError={() => setUnavailable(true)} />}
  </span>;
}

/** Both templates and scoped skills edit only the current New Chat draft. */
export function HomeActions() {
  const { t } = useTranslation();
  const label = useSkillLabels();
  const preferences = useHomePreferences();
  const { pins, catalog, stages, showAll, prepareSkill } = useStageActions(preferences);
  const regionId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  useWorkbenchStore(homePromptScope);
  const sameScope = captureHomePromptScope(useWorkbenchStore.getState());
  const shortcuts = visibleItems(preferences.shortcuts);
  const workflows = visibleItems(preferences.gallery);
  function focusDraft() {
    setExpanded(false);
    globalThis.document?.querySelector<HTMLTextAreaElement>('.dcc-chat-pane .dcc-composer-box textarea')
      ?.focus({ preventScroll: true });
  }
  function chooseSkill(pin: StageAction | 'all') {
    prepareSkill(pin, label('draft'), focusDraft);
  }
  function prepare(id: HomeItem) {
    const state = useWorkbenchStore.getState();
    if (state.railView !== 'home' || !sameScope(state) || !isNewChat(state)) return;
    const current = useHomePreferences.getState();
    if (![...visibleItems(current.shortcuts), ...visibleItems(current.gallery)].includes(id)) return;
    const existing = id === 'plan' || id === 'inspect' || id === 'review';
    const prompt = t(existing ? homeDraftKey(id, state.activeBoundDccId) : 'chatLayout.' + id + 'Draft');
    const text = applyPromptCardIntent(state.composerText, { edit: 'replace', text: prompt });
    if (text !== state.composerText) state.setComposerText(text);
    focusDraft();
  }
  const cards = [
    ...workflows.map(id => ({
      id, title: t('chatLayout.' + id), output: t('chatLayout.' + id + 'Output'),
      preview: <WorkflowPreview id={id} />, choose: () => prepare(id),
    })),
    ...pins.filter(pin => pin.group === 'gallery').map(pin => ({
      id: 'skill:' + pin.skillId, title: pin.display?.name || '$' + pin.skillId, choose: () => chooseSkill(pin),
      output: pin.display ? pin.display.description || '$' + pin.skillId :
        catalog.get(pin.skillId)?.description || label(pin.phase),
      preview: <span className="dcc-workflow-preview" aria-hidden><Zap size={24} /></span>,
    })),
  ];
  const hasSkills = showAll || stages.size > 0;
  if (!shortcuts.length && !cards.length && !hasSkills) return null;
  return (
    <div className="dcc-home-actions mx-auto flex w-full min-w-0 flex-col gap-4"
      data-stage-actions={hasSkills || undefined}
      onKeyDown={event => {
        if (!expanded || event.key !== 'Escape' || event.defaultPrevented ||
            event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        toggle.current?.focus({ preventScroll: true });
      }}>
      <FocusShortcuts label={t('chatLayout.shortcuts')}
        actions={shortcuts.map(id => ({
          id: id as FocusShortcut, label: t('chatLayout.' + id), onChoose: () => prepare(id),
        }))}
        inspiration={cards.length ? {
          button: toggle, expanded, regionId, label: t('homeIdeas.discover'), title: t('chatLayout.gallery'),
          onToggle: () => setExpanded(value => !value),
        } : undefined} />
      {hasSkills && <StageShortcuts pins={pins} stages={stages} showAll={showAll} onChoose={chooseSkill} />}
      {cards.length > 0 && (
        <section id={regionId} hidden={!expanded} aria-label={t('chatLayout.gallery')} className="dcc-workflow-gallery"
          data-skill-cards={cards.length > workflows.length || undefined}>
          {cards.map(card => (
            <button key={card.id} type="button" data-home-workflow={card.id} onClick={card.choose} title={card.title}
              className="min-w-0 rounded-xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-left hover:border-[var(--dcc-border-strong)]">
              {card.preview}
              <span className="block min-w-0 space-y-1 px-3 py-2">
                <span className="block truncate text-sm font-medium">{card.title}</span>
                <span className="block text-xs leading-4 text-[var(--dcc-secondary)]">{card.output}</span>
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
