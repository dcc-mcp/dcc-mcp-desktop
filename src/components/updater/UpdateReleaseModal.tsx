import { useEffect, useMemo, useRef } from 'react';
import { AlertTriangle, ExternalLink, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openExternalUrl } from '../../api/workbenchCommands';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { ReleaseIndex } from './ReleaseIndex';
import { selectReleaseNotes } from './selectReleaseNotes';
import { desktopInstallBlockerKey, InstallButton, UpdateStatus } from './UpdateStatus';

// Match the two GitHub routes produced by the native migration planner.
function officialReleaseLink(url: string | null, route: 'compare' | 'releases/tag') {
  const prefix = 'https://github.com/dcc-mcp/dcc-mcp-desktop/' + route + '/';
  if (!url?.startsWith(prefix)) return null;
  const versions = url.slice(prefix.length).split('...');
  return versions.length === (route === 'compare' ? 2 : 1)
    && versions.every((v) => /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(v)) ? url : null;
}

function BrandEmblem() {
  return (
    <svg
      width="34"
      height="34"
      viewBox="0 0 96 96"
      aria-hidden="true"
      className="shrink-0 rounded-[9px]"
    >
      <rect width="96" height="96" rx="22" fill="#102544" />
      <g transform="translate(4.8 3) scale(0.9)">
        <path
          fill="#FFFEF8"
          fillRule="evenodd"
          d="M10 35Q10 14 31 14H64C80 14 88 26 88 43S79 72 61 72H54L34 86V72H31Q10 72 10 51Z M27 36Q27 33 30 33H37Q40 33 40 36V50Q40 53 37 53H30Q27 53 27 50Z M56 43C56 30 71 30 71 43C71 56 56 56 56 43Z"
        />
        <path d="M60 82L70 72L80 82L70 92Z" fill="#16B9E6" />
      </g>
    </svg>
  );
}

/**
 * Centered matte-dark release notes & update modal.
 * Keeps the main workspace completely unobstructed until the user chooses to inspect an update.
 */
export function UpdateReleaseModal() {
  const { t, i18n } = useTranslation();
  const state = useDesktopUpdaterStore();
  const {
    updateModalOpen,
    phase,
    channel,
    currentVersion,
    availableVersion,
    notes,
    notesI18n,
    pubDate,
    isMultiVersionJump,
    directUpgradeSupported,
    bridgeRequiredVersion,
    bridgeDownloadUrl: bridgeUrl,
    compareChangelogUrl: compareUrl,
    closeUpdateModal,
    dismissBanner,
    skipVersion,
    installUpdate,
  } = state;

  const isOpen =
    updateModalOpen &&
    Boolean(availableVersion) &&
    ['available', 'downloading', 'installing', 'ready', 'error'].includes(phase);

  // Occlude native child WebView2 surfaces so the modal always renders cleanly above them.
  useOverlayOcclusion(isOpen);

  const busy = phase === 'downloading' || phase === 'installing' || phase === 'ready';

  const dialogRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        closeUpdateModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocus?.focus?.();
    };
  }, [isOpen, busy, closeUpdateModal]);

  const selectedNotes = useMemo(
    () => selectReleaseNotes(i18n.language, notesI18n, notes),
    [i18n.language, notesI18n, notes],
  );

  if (!isOpen || !availableVersion) return null;

  const parsedDate = pubDate ? new Date(pubDate) : null;
  const formattedDate =
    parsedDate && Number.isFinite(parsedDate.getTime())
      ? parsedDate.toLocaleDateString(i18n.resolvedLanguage || undefined)
      : null;

  const showProgressStrip = phase !== 'available';
  const bridgeDownloadUrl = officialReleaseLink(bridgeUrl, 'releases/tag');
  const compareChangelogUrl = officialReleaseLink(compareUrl, 'compare');

  return (
    <div
      data-testid="desktop-update-modal-backdrop"
      onClick={() => {
        if (!busy) closeUpdateModal();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="desktop-update-modal-title"
        data-testid="desktop-update-modal"
        onClick={(event) => event.stopPropagation()}
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        className="dcc-scroll-thin max-h-[calc(100vh-32px)] w-full max-w-[880px] overflow-y-auto [overflow-wrap:anywhere] rounded-[16px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)]"
      >
        {/* Clean Brand Header — single clear hierarchy, no competing pill noise */}
        <header className="flex items-start justify-between gap-3 border-b border-[var(--dcc-divider)] px-3 sm:px-6 py-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <BrandEmblem />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="desktop-update-modal-title"
                  className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--dcc-text)]"
                >
                  DCC Buddy
                </h2>
                <span className="shrink-0 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-[1px] font-mono-tabular text-[10px] font-medium text-[var(--dcc-muted)]">
                  {t(`desktopUpdate.channels.${channel}`)}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-[var(--dcc-muted)]">
                <span>{t('cards.current')} <bdi className="font-mono-tabular">{currentVersion || t('cards.unknown')}</bdi></span>
                <span aria-hidden="true">→</span>
                <span className="text-[var(--dcc-text)]">{t('cards.target')} <bdi className="font-mono-tabular">{availableVersion}</bdi></span>
                {formattedDate && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{formattedDate}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {!busy && (
            <button
              type="button"
              data-testid="desktop-update-modal-close"
              aria-label={t('desktopUpdate.remindLater')}
              onClick={closeUpdateModal}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={14} aria-hidden />
            </button>
          )}
        </header>

        {/* Multi-Version Jump Notice or Bridge Release Gate */}
        {!directUpgradeSupported && bridgeRequiredVersion ? (
          <div
            data-testid="desktop-update-bridge-notice"
            className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] px-3 sm:px-6 py-2.5 text-[11.5px] text-[var(--dcc-pr-error-fg)]"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
              <span>
                {t('desktopUpdate.bridgeRequired', {
                  current: currentVersion,
                  bridge: bridgeRequiredVersion,
                  next: availableVersion,
                })}
              </span>
            </div>
            {bridgeDownloadUrl && (
              <button
                type="button"
                onClick={() => void openExternalUrl(bridgeDownloadUrl)}
                className="inline-flex max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-pr-error-border)] px-2 py-1 text-[11px] font-medium hover:opacity-90"
              >
                <span className="min-w-0 truncate">{t('desktopUpdate.openBridgeRelease', { bridge: bridgeRequiredVersion })}</span>
                <ExternalLink size={11} aria-hidden />
              </button>
            )}
          </div>
        ) : !directUpgradeSupported ? (
          <p role="status" className="px-3 py-2 text-xs sm:px-6">{t('cards.manual')}</p>
        ) : isMultiVersionJump ? (
          <div
            data-testid="desktop-update-jump-notice"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 sm:px-6 py-2 text-[11.5px] text-[var(--dcc-secondary)]"
          >
            <span className="min-w-0">
              {t('desktopUpdate.multiVersionJump', {
                current: currentVersion,
                next: availableVersion,
              })}
            </span>
            {compareChangelogUrl && (
              <button
                type="button"
                onClick={() => void openExternalUrl(compareChangelogUrl)}
                className="inline-flex max-w-full shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-[var(--dcc-link)] hover:underline"
              >
                <span>{t('desktopUpdate.viewFullComparison')}</span>
                <ExternalLink size={11} aria-hidden />
              </button>
            )}
          </div>
        ) : null}

        {/* Live Progress / Error Strip (only rendered when actively downloading/installing/restarting/error) */}
        {showProgressStrip && (
          <div className="border-b border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 sm:px-6 py-3">
            <UpdateStatus state={state} />
          </div>
        )}

        {/* Direct, Borderless Release Notes Body — zero nested cards or redundant accordions */}
        <div
          data-testid="release-notes-body"
          lang={selectedNotes.language}
          className="px-3 sm:px-6 py-4 text-[13px] leading-[1.65] text-[var(--dcc-secondary)] [overflow-wrap:anywhere]"
        >
          {selectedNotes.fallback && (
            <p
              data-testid="release-notes-fallback"
              className="mb-2 text-[11px] text-[var(--dcc-muted)]"
            >
              {selectedNotes.language
                ? t('desktopUpdate.fallbackLanguage', {
                    language: t(`desktopUpdate.languages.${selectedNotes.language}`),
                  })
                : t('desktopUpdate.originalNotes')}
            </p>
          )}

          {selectedNotes.text ? (
            <ReleaseIndex key={availableVersion + i18n.language} text={selectedNotes.text} version={availableVersion} />
          ) : (
            <p className="text-[var(--dcc-muted)]">{t('desktopUpdate.emptyNotes')}</p>
          )}

          {selectedNotes.truncated && (
            <p className="mt-2 text-[11px] text-[var(--dcc-muted)]">
              {t('desktopUpdate.shortenedNotes')}
            </p>
          )}
        </div>

        {/* Calm Continuity Note + Clear Action Hierarchy */}
        <footer className="sticky bottom-0 space-y-2.5 border-t border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3 sm:px-6 py-3.5">
          {phase === 'available' && directUpgradeSupported && (
            <p className="flex items-center gap-1.5 text-[11px] text-[var(--dcc-muted)]">
              <ShieldCheck size={12.5} aria-hidden className="shrink-0 text-[var(--dcc-link)]" />
              <span>{t('desktopUpdate.reconnectHint')}</span>
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {phase === 'available' ? (
              <button
                type="button"
                data-testid="desktop-update-skip"
                onClick={() => skipVersion(availableVersion)}
                className="shrink-0 whitespace-nowrap rounded-md px-2 py-1.5 text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                {t('desktopUpdate.skipVersion')}
              </button>
            ) : (
              <span />
            )}

            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {!busy && (
                <button
                  type="button"
                  data-testid="desktop-update-remind-later"
                  onClick={dismissBanner}
                  className="inline-flex min-h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  {t('desktopUpdate.remindLater')}
                </button>
              )}
              {phase === 'error' && desktopInstallBlockerKey(state.errorMessage) && (
                <button type="button" data-testid="desktop-update-recheck"
                  onClick={() => void state.checkForUpdate({ silentAutoInstall: false })}
                  className="inline-flex min-h-8 shrink-0 items-center whitespace-nowrap rounded-md bg-[var(--dcc-ink-btn)] px-3 text-xs font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 focus-visible:outline-offset-2 [@media(pointer:coarse)]:min-h-11">
                  {t('desktopUpdate.checkNow')}
                </button>
              )}
              {phase === 'available' && directUpgradeSupported && (
                <InstallButton
                  onInstall={() => void installUpdate({ restartAfterInstall: true })}
                />
              )}
            </div>
          </div>
        </footer>
      </section>
    </div>
  );
}
