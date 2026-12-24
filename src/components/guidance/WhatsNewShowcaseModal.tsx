import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ExternalLink, Sparkles, X } from 'lucide-react';
import {
  DESKTOP_OFFICIAL_DOWNLOAD_URL,
  pickLocalizedText,
} from '../../config/platformDownloads';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import {
  getBundledAppVersion,
  getShowcaseEntry,
  listShowcaseVersions,
} from '../../services/showcaseRegistry';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import type { ShowcaseSchematicPreset } from '../../types/guidance';
import { CardLabel, ReleaseNotesMarkdown } from '../updater/ReleaseNotesMarkdown';
import { selectReleaseNotes } from '../updater/selectReleaseNotes';

function FeatureSchematic({ preset }: { preset: ShowcaseSchematicPreset }) {
  if (preset === 'spaces-and-projects') {
    return (
      <div className="space-y-2 text-[12px]">
        <div className="flex items-center justify-between gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-[10px] text-[var(--dcc-muted)]">⌄</span>
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded bg-[var(--dcc-connected)]/15 font-mono-tabular text-[9.5px] font-bold text-[var(--dcc-connected)]">
              ST
            </span>
            <span className="font-medium text-[var(--dcc-text)]">SpeedTree</span>
            <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">(4)</span>
          </div>
          <span className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            oak_hero_v04.spm · pine_lod0.spm
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] font-mono-tabular text-[10px] font-bold text-[var(--dcc-link)]">
              A
            </span>
            <span className="truncate text-[var(--dcc-secondary)]">
              stagecut · 增强自动剪辑与特效能力
            </span>
          </div>
          <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-link)]">
            ⎇ feat/auto-effects
          </span>
        </div>
      </div>
    );
  }

  if (preset === 'bot-and-engines') {
    return (
      <div className="grid grid-cols-2 gap-2 text-[11.5px]">
        {[
          { short: 'A', name: 'Antigravity', meta: 'Gemini 4 · 高', ready: true, color: 'var(--dcc-link)' },
          { short: '✳', name: 'Claude Code', meta: 'Opus 4.6 · 极高', ready: true, color: 'var(--dcc-warning)' },
          { short: '◎', name: 'Codex', meta: 'GPT-5.4 · 中', ready: true, color: 'var(--dcc-text)' },
          { short: 'C', name: 'Cursor Agent', meta: '前往官网下载 ↗', ready: false, color: 'var(--dcc-muted)' },
        ].map((item) => (
          <div
            key={item.name}
            className="flex items-center justify-between gap-2 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-2"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="grid h-5 w-5 shrink-0 place-items-center rounded bg-[var(--dcc-canvas)] font-mono-tabular text-[10px] font-bold"
                style={{ color: item.color }}
              >
                {item.short}
              </span>
              <div className="min-w-0">
                <div className="truncate font-medium text-[var(--dcc-text)]">{item.name}</div>
                <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  {item.meta}
                </div>
              </div>
            </div>
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                item.ready ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-subtle)]'
              }`}
            />
          </div>
        ))}
      </div>
    );
  }

  if (preset === 'orchestration-cli') {
    return (
      <div className="space-y-2 font-mono-tabular text-[11px]">
        <div className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2 text-[var(--dcc-secondary)]">
          <div className="text-[10px] uppercase tracking-wider text-[var(--dcc-muted)]">
            CLI-First · Zero MCP Config
          </div>
          <div className="mt-1 truncate text-[var(--dcc-text)]">
            $ cuemesh skills get orchestration --output json
          </div>
        </div>
        <div className="flex items-center justify-between rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
          <span className="text-[var(--dcc-secondary)]">Windows · WSL AI Accounts</span>
          <span className="text-[var(--dcc-connected)]">● Read-Only Scoped</span>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-3 gap-2 text-center">
      {[
        { metric: '60 FPS', label: 'DCC 实时视口' },
        { metric: '3×', label: '断点自动布局审计' },
        { metric: '0 tok', label: '默认休眠零打扰' },
      ].map((m) => (
        <div
          key={m.label}
          className="rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-3"
        >
          <div className="font-mono-tabular text-[16px] font-semibold text-[var(--dcc-text)]">
            {m.metric}
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--dcc-muted)]">{m.label}</div>
        </div>
      ))}
    </div>
  );
}

/**
 * Master-Detail What's New Showcase Modal unified with `release-notes/<ver>/<locale>.md`.
 * Falls back gracefully to `ReleaseNotesMarkdown` when a release has no structured showcase.
 */
export function WhatsNewShowcaseModal() {
  const { t, i18n } = useTranslation();
  const {
    whatsNewOpen,
    whatsNewVersion,
    autoShowShowcasePolicy,
    closeWhatsNew,
    setWhatsNewVersion,
    setAutoShowShowcasePolicy,
  } = useGuidanceStore();

  useOverlayOcclusion(whatsNewOpen);

  const versions = useMemo(() => listShowcaseVersions(), []);
  const entry = getShowcaseEntry(whatsNewVersion);
  const version = entry?.version ?? whatsNewVersion;
  const features = entry?.showcase?.features ?? [];
  const hasRich = features.length > 0;

  const [viewMode, setViewMode] = useState<'visual' | 'markdown'>(hasRich ? 'visual' : 'markdown');
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    setSelectedIdx(0);
    setViewMode(features.length > 0 ? 'visual' : 'markdown');
  }, [whatsNewVersion, features.length]);

  useEffect(() => {
    if (!whatsNewOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeWhatsNew();
      } else if (viewMode === 'visual' && features.length > 1 && !(event.target instanceof HTMLSelectElement)) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
          event.preventDefault();
          setSelectedIdx((i) => (i + 1) % features.length);
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
          event.preventDefault();
          setSelectedIdx((i) => (i - 1 + features.length) % features.length);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [whatsNewOpen, viewMode, features.length, closeWhatsNew]);

  const markdownSelected = useMemo(
    () =>
      selectReleaseNotes(
        i18n.language,
        entry?.notesByLocale ?? null,
        entry?.notesByLocale['en-US'] ?? null,
      ),
    [i18n.language, entry],
  );

  if (!whatsNewOpen) return null;

  const currentFeature = features[selectedIdx] ?? features[0] ?? null;

  return (
    <div
      data-testid="whats-new-backdrop"
      onClick={closeWhatsNew}
      className="fixed inset-0 z-[55] flex items-center justify-center bg-black/58 p-4 backdrop-blur-[1.5px]"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
        data-testid="whats-new-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        className="flex [overflow-wrap:anywhere] h-[min(580px,calc(100vh-32px))] w-full max-w-[820px] flex-col overflow-hidden rounded-[18px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-sidebar)] text-[var(--dcc-text)]"
      >
        {/* Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--dcc-divider)] px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex min-w-0 items-center gap-2">
            <select
              aria-label={t('guidance.whatsNew.versionSelect')}
              value={version}
              onChange={(e) => setWhatsNewVersion(e.target.value)}
              className="h-[30px] min-w-0 max-w-[56vw] truncate rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
            >
              {!entry && <option value={version}>v{version}</option>}
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                  {v.version === getBundledAppVersion() ? ` · ${t('cards.runningVersion')}` : ''}
                </option>
              ))}
            </select>
            <h2
              id="whats-new-title"
              className="min-w-0 truncate text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]"
            >
              {t('guidance.whatsNew.title')}
            </h2>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {hasRich && (
              <div className="inline-flex rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
                <button
                  type="button"
                  data-testid="whats-new-tab-visual"
                  onClick={() => setViewMode('visual')}
                  className={`whitespace-nowrap rounded-[7px] px-2.5 py-1 text-[12px] transition-colors ${
                    viewMode === 'visual'
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {t('guidance.whatsNew.visualTab')}
                </button>
                <button
                  type="button"
                  data-testid="whats-new-tab-markdown"
                  onClick={() => setViewMode('markdown')}
                  className={`whitespace-nowrap rounded-[7px] px-2.5 py-1 text-[12px] transition-colors ${
                    viewMode === 'markdown'
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {t('guidance.whatsNew.changelogTab')}
                </button>
              </div>
            )}

            <button
              type="button"
              data-testid="whats-new-close"
              aria-label={t('guidance.common.close')}
              onClick={closeWhatsNew}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Body */}
        {viewMode === 'visual' && currentFeature ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
            {/* Master Rail */}
            <nav
              aria-label={t('guidance.whatsNew.highlightsNav')}
              className="dcc-scroll-thin-responsive flex shrink-0 gap-1.5 overflow-x-auto border-b border-[var(--dcc-divider)] p-3 sm:w-[244px] sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:border-b-0 sm:border-r"
            >
              {features.map((feat, idx) => {
                const active = idx === selectedIdx;
                return (
                  <button
                    key={feat.id}
                    type="button"
                    data-testid={`whats-new-item-${feat.id}`}
                    onClick={() => setSelectedIdx(idx)}
                    className={`flex shrink-0 flex-col gap-1 rounded-[10px] border px-3 py-2.5 max-w-[72vw] text-left transition-colors sm:w-full ${
                      active
                        ? 'border-[var(--dcc-card-border)] bg-[var(--dcc-active)]'
                        : 'border-transparent hover:bg-[var(--dcc-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[9.5px] uppercase tracking-wider text-[var(--dcc-muted)]">
                        {feat.category}
                      </span>
                      <span className="shrink-0 rounded-full border border-[var(--dcc-link)]/30 bg-[var(--dcc-link)]/15 px-1.5 py-[1px] font-mono-tabular text-[9.5px] font-semibold uppercase text-[var(--dcc-link)]">
                        {feat.badge}
                      </span>
                    </div>
                    <span
                      className={`line-clamp-2 text-[12.5px] leading-snug ${
                        active
                          ? 'font-semibold text-[var(--dcc-text)]'
                          : 'font-medium text-[var(--dcc-secondary)]'
                      }`}
                    >
                      <CardLabel text={pickLocalizedText(feat.title, i18n.language)} />
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* Detail Stage */}
            <div className="dcc-scroll-thin flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-3 sm:p-6">
              <div className="flex min-h-[160px] shrink-0 flex-col justify-center rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-4">
                <FeatureSchematic preset={currentFeature.schematic} />
              </div>

              <div>
                <h3 className="text-[17.5px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
                  <CardLabel text={pickLocalizedText(currentFeature.title, i18n.language)} />
                </h3>
                <p className="mt-1.5 text-[13px] leading-[1.6] text-[var(--dcc-muted)]">
                  <CardLabel text={pickLocalizedText(currentFeature.summary, i18n.language)} />
                </p>
              </div>

              <ul className="space-y-1.5 text-[12.5px] leading-[1.55] text-[var(--dcc-secondary)]">
                {currentFeature.bullets.map((bullet, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-muted)]" />
                    <span><CardLabel text={pickLocalizedText(bullet, i18n.language)} /></span>
                  </li>
                ))}
              </ul>

              <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
                {currentFeature.action && (
                  <button
                    type="button"
                    data-testid="whats-new-try-cta"
                    onClick={() => {
                      closeWhatsNew();
                      executeGuidanceAction(currentFeature.action!.run);
                    }}
                    className="inline-flex h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] bg-[var(--dcc-ink-btn)] px-4 text-[12.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                  >
                    <span>{pickLocalizedText(currentFeature.action.label, i18n.language)}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    executeGuidanceAction({
                      type: 'open_external_download',
                      url: currentFeature.fallbackDownloadUrl || DESKTOP_OFFICIAL_DOWNLOAD_URL,
                    })
                  }
                  className="inline-flex h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 text-[12px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <span>{t('guidance.common.officialDownload')}</span>
                  <ExternalLink size={12} className="shrink-0" />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div lang={markdownSelected.language} className="dcc-scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 text-[13px] leading-[1.68] text-[var(--dcc-secondary)]">
            {markdownSelected.fallback && markdownSelected.language && (
              <p className="mb-2 text-xs text-[var(--dcc-muted)]">
                {t('desktopUpdate.fallbackLanguage', { language: t('desktopUpdate.languages.' + markdownSelected.language) })}
              </p>
            )}
            {markdownSelected.text ? (
              <ReleaseNotesMarkdown
                text={markdownSelected.text}
                labels={{
                  table: t('desktopUpdate.markdown.table'),
                  complete: t('desktopUpdate.markdown.complete'),
                  incomplete: t('desktopUpdate.markdown.incomplete'),
                  simplified: t('desktopUpdate.markdown.simplified'),
                }}
              />
            ) : (
              <div className="space-y-3">
                <p className="text-[var(--dcc-muted)]">
                  {entry?.showcase
                    ? <CardLabel text={pickLocalizedText(entry.showcase.headline, i18n.language)} />
                    : t('desktopUpdate.emptyNotes')}
                </p>
                <ul className="space-y-2">
                  {features.map((f) => (
                    <li key={f.id}>
                      <strong className="text-[var(--dcc-text)]">
                        <CardLabel text={pickLocalizedText(f.title, i18n.language)} />
                      </strong>
                      <br /><CardLabel text={pickLocalizedText(f.summary, i18n.language)} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {markdownSelected.truncated && <p className="mt-2 text-xs">{t('desktopUpdate.shortenedNotes')}</p>}
          </div>
        )}

        {/* Footer */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--dcc-divider)] px-3 py-3 sm:px-6 sm:py-3.5">
          <div className="flex items-center gap-3">
            {viewMode === 'visual' && features.length > 0 && (
              <span className="font-mono-tabular text-[11.5px] text-[var(--dcc-muted)]">
                {selectedIdx + 1} / {features.length}
              </span>
            )}
            <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--dcc-muted)]">
              <input
                type="checkbox"
                checked={autoShowShowcasePolicy !== 'never'}
                onChange={(e) =>
                  setAutoShowShowcasePolicy(e.target.checked ? 'major_minor' : 'never')
                }
                className="h-3.5 w-3.5 accent-[var(--dcc-text)]"
              />
              <span>{t('guidance.whatsNew.autoPromptToggle')}</span>
            </label>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {viewMode === 'visual' && features.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setSelectedIdx((i) => (i - 1 + features.length) % features.length)}
                  aria-label={t('guidance.whatsNew.prev')}
                  className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIdx((i) => (i + 1) % features.length)}
                  aria-label={t('guidance.whatsNew.next')}
                  className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <ChevronRight size={14} />
                </button>
              </>
            )}
            <button
              type="button"
              data-testid="whats-new-ack-btn"
              onClick={closeWhatsNew}
              className="inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
            >
              {t('guidance.whatsNew.gotIt')}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

/**
 * Orca-style Just-in-Time bottom micro-bar rendered inside Terminal / Emulator / DCC tools
 * when CLI skill integration is available (dismissible, zero modal interruption).
 */
export function JustInTimeSkillBar({
  barId,
  message,
  actionLabel,
  onInstall,
}: {
  barId: string;
  message: string;
  actionLabel: string;
  onInstall: () => void;
}) {
  const { t } = useTranslation();
  const { dismissedSkillBars, dismissSkillBar } = useGuidanceStore();
  if (dismissedSkillBars.includes(barId)) return null;

  return (
    <div
      data-testid={`jit-skill-bar-${barId}`}
      className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-3.5 py-2 text-[12px]"
    >
      <div className="flex min-w-0 items-center gap-2 text-[var(--dcc-secondary)]">
        <Sparkles size={13} className="shrink-0 text-[var(--dcc-muted)]" />
        <span className="min-w-0 truncate">{message}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => dismissSkillBar(barId)}
          className="shrink-0 whitespace-nowrap rounded px-2 py-1 text-[11.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          {t('guidance.common.notNow')}
        </button>
        <button
          type="button"
          onClick={onInstall}
          className="inline-flex h-[26px] shrink-0 items-center whitespace-nowrap rounded-[7px] bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
        >
          {actionLabel}
        </button>
      </div>
    </div>
  );
}

export default WhatsNewShowcaseModal;
