import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { PinGlyph } from '../../components/ui/choiceIcons';
import { ArrowDown, ArrowUp, RotateCcw } from 'lucide-react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import {
  changeHomeItem, resetHomePreferences, saveHomePreferences, useHomePreferences, type HomeGroup,
} from './homePreferences';
import { SnowPreference } from './ComposerSnow';
import { SeasonPreview } from './occasion/SeasonPreview';
import { SkillSettings } from './stageSkills/SkillSettings.js';

function HomeListSettings({ group }: { group: HomeGroup }) {
  const { t } = useTranslation();
  const list = useHomePreferences(state => state[group]);
  const title = t('chatLayout.' + group);
  return (
    <section aria-label={title} className="space-y-1">
      <label className="flex min-h-9 items-center gap-2 font-medium">
        <input type="checkbox" checked={list.visible} data-home-group={group}
          onChange={() => saveHomePreferences({ [group]: { ...list, visible: !list.visible } })} />
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </label>
      {list.visible && list.order.map((id, index) => {
        const name = t('chatLayout.' + id);
        return <div key={id} className="flex min-w-0 items-center gap-1 text-[var(--dcc-secondary)]">
          <label className="flex min-h-9 min-w-0 flex-1 items-center gap-2">
            <input type="checkbox" data-home-item={id} checked={!list.hidden.includes(id)}
              aria-label={t('chatLayout.show', { name })} onChange={() => changeHomeItem(group, id, 'toggle')} />
            <span className="min-w-0 truncate" title={name}>{name}</span>
          </label>
          {(['pin', 'earlier', 'later'] as const).map(action => {
            if (action === 'pin' && group !== 'gallery') return null;
            const Icon = action === 'pin' ? PinGlyph : action === 'earlier' ? ArrowUp : ArrowDown;
            const label = t('chatLayout.' + action, { name });
            const disabled = index === (action === 'later' ? list.order.length - 1 : 0);
            return <button key={action} type="button" data-move={action} data-item={id}
              title={label} aria-label={label} aria-disabled={disabled}
              className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-[var(--dcc-hover)] aria-disabled:opacity-40"
              onClick={() => { if (!disabled) changeHomeItem(group, id, action); }}>
              <Icon size={15} aria-hidden />
            </button>;
          })}
        </div>;
      })}
    </section>
  );
}

export default function HomePreferencesDialog({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const title = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useOverlayOcclusion(true);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={title} onCancel={close} data-testid="home-preferences"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}
      className="dcc-home-settings m-auto w-[420px] max-w-[calc(100vw-24px)] rounded-2xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-0 text-sm text-[var(--dcc-text)] backdrop:bg-black/40">
      <div className="flex max-h-[calc(100dvh-36px)] flex-col">
        <h2 id={title} className="shrink-0 px-4 pt-4 text-base font-semibold">{t('chatLayout.home')}</h2>
        <div className="dcc-scroll-thin min-h-0 space-y-3 overflow-y-auto p-4">
          <HomeListSettings group="shortcuts" />
          <HomeListSettings group="gallery" />
          <SkillSettings />
          <SnowPreference />
          <SeasonPreview />
        </div>
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--dcc-divider)] p-3">
          <button type="button" onClick={resetHomePreferences} data-home-reset
            className="inline-flex min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2 text-xs hover:bg-[var(--dcc-hover)]">
            <RotateCcw size={14} aria-hidden />{t('chatLayout.reset')}
          </button>
          <button type="button" onClick={close} data-home-done
            className="min-h-9 shrink-0 whitespace-nowrap rounded-lg bg-[var(--dcc-ink-btn)] px-4 text-[var(--dcc-ink-btn-fg)]">
            {t('chatLayout.done')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
