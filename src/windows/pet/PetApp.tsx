import { isVoxySkin, nextVoxySkin } from '../../types/workbench';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatIcon, PinIcon } from '@auroraview/icons/ui';
import {
  ArrowRight,
  ExternalLink,
  RefreshCw,
  X,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import {
  emitBuddyEvent,
  openMainWindow,
  subscribeBuddyEvents,
  togglePetWindow,
  windowSetAlwaysOnTop,
  windowStartDragging,
} from '../../api/workbenchCommands';
import { readCompanionSkin } from '../../lib/companionPreferences';
import { isPersonaState } from '../../lib/assistantExecution';
import { VoxyDeskScene } from '../../components/VoxyMascot';
import { setAppLocale } from '../../i18n';
import type { AssistantAppearance, OraPhase, VoxySkin } from '../../types/workbench';

export default function PetApp() {
  const { t } = useTranslation();
  const [appearance, setAppearance] = useState<AssistantAppearance>(() => ({
    skin: readCompanionSkin(), state: 'idle',
  }));
  const { skin, state } = appearance;
  const [agentName, setAgentName] = useState<string>('');
  const [phase, setPhase] = useState<OraPhase>('idle');
  const [keyCount, setKeyCount] = useState(0);
  const [clickCount, setClickCount] = useState(0);
  const [activeKeyIdx, setActiveKeyIdx] = useState<number | null>(null);
  const [leftHit, setLeftHit] = useState(false);
  const [rightHit, setRightHit] = useState(false);
  const [mousePressed, setMousePressed] = useState(false);

  const [pinned, setPinned] = useState(true);
  const [yieldHidden, setYieldHidden] = useState(false);
  const [hoverTranslucent, setHoverTranslucent] = useState(false);
  const [draggingPet, setDraggingPet] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [approvalCmd, setApprovalCmd] = useState<string | null>(null);

  useEffect(() => {
    void cuemeshClient
      .getRuntimeConfig()
      .then((cfg) => {
        if (cfg?.agentName) setAgentName(cfg.agentName);
      })
      .catch(() => undefined);

    let yieldTimer: number | undefined;
    let revision = -1;
    let disposed = false;
    const unlistenPromise = subscribeBuddyEvents((ev) => {
      if (disposed) return;
      if (ev.type === 'assistant_changed') {
        if (!Number.isSafeInteger(ev.revision) || ev.revision <= revision ||
          !isVoxySkin(ev.appearance?.skin) || !isPersonaState(ev.appearance?.state) ||
          (ev.appearance.avatar != null && typeof ev.appearance.avatar !== 'string')) return;
        revision = ev.revision;
        setAppearance(ev.appearance);
      } else if (ev.type === 'skin_changed' && isVoxySkin(ev.skin)) {
        setAppearance((current) => ({ ...current, skin: ev.skin! }));
      } else if (ev.type === 'agent_renamed' && ev.message) {
        setAgentName(ev.message);
      } else if (ev.type === 'locale_changed' && ev.locale) {
        void setAppLocale(ev.locale);
      } else if (ev.type === 'orav' && ev.phase) {
        setPhase(ev.phase);
      } else if (ev.type === 'yield_overlay') {
        setYieldHidden(true);
        window.clearTimeout(yieldTimer);
        yieldTimer = window.setTimeout(() => setYieldHidden(false), ev.ttl_ms ?? 600);
      } else if (ev.type === 'approval' && ev.command) {
        setApprovalCmd(ev.command);
      }
    });

    void unlistenPromise.then(() => {
      if (!disposed) return emitBuddyEvent({ type: 'assistant_requested' });
    }).catch(() => undefined);

    const onKeyDown = () => {
      const randomKey = Math.floor(Math.random() * 27);
      setKeyCount((c) => c + 1);
      setActiveKeyIdx(randomKey);
      if (randomKey % 2 === 0) {
        setLeftHit(true);
        window.setTimeout(() => setLeftHit(false), 160);
      } else {
        setRightHit(true);
        window.setTimeout(() => setRightHit(false), 160);
      }
      window.setTimeout(() => setActiveKeyIdx(null), 170);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      disposed = true;
      window.clearTimeout(yieldTimer);
      window.removeEventListener('keydown', onKeyDown);
      void unlistenPromise.then((fn) => fn());
    };
  }, []);

  const triggerPawTap = () => {
    const idx = Math.floor(Math.random() * 27);
    setClickCount((c) => c + 1);
    setMousePressed(true);
    setActiveKeyIdx(idx);
    setRightHit(true);
    window.setTimeout(() => {
      setMousePressed(false);
      setRightHit(false);
      setActiveKeyIdx(null);
    }, 180);
  };

  const switchOfficialSkin = () => {
    const next: VoxySkin = nextVoxySkin(skin);
    setAppearance((current) => ({ ...current, skin: next }));
    void emitBuddyEvent({ type: 'skin_changed', skin: next });
    setContextMenuOpen(false);
  };

  const togglePin = () => {
    const next = !pinned;
    setPinned(next);
    windowSetAlwaysOnTop(next);
  };

  const sendMiniPrompt = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!promptText.trim()) return;
    void emitBuddyEvent({
      type: 'orav',
      phase: 'act',
      skin,
      message: promptText.trim(),
    });
    setPromptText('');
    setPromptOpen(false);
  };

  const phaseLabel: Record<OraPhase, string> = {
    idle: t('pet.phaseIdle'),
    observe: t('pet.phaseObserve'),
    reason: t('pet.phaseReason'),
    act: t('pet.phaseAct'),
    verify: t('pet.phaseVerify'),
  };

  const isInteracting = promptOpen || contextMenuOpen || Boolean(approvalCmd) || draggingPet;
  const resolvedOpacity = yieldHidden ? 0 : hoverTranslucent && !isInteracting ? 0.34 : 1;

  return (
    <div
      data-pet-hover-fade={hoverTranslucent && !isInteracting ? 'true' : 'false'}
      onPointerEnter={() => setHoverTranslucent(true)}
      onPointerLeave={() => {
        setHoverTranslucent(false);
        setDraggingPet(false);
      }}
      onContextMenu={(ev) => {
        ev.preventDefault();
        setContextMenuOpen((v) => !v);
      }}
      style={{ opacity: resolvedOpacity }}
      className="relative flex h-full w-full flex-col items-center justify-end p-2 transition-opacity duration-200 select-none"
    >
      {approvalCmd && (
        <div className="mb-1 flex w-[248px] items-center justify-between gap-2 rounded-xl border border-[#3b82f6]/40 bg-[#18191f]/95 px-2.5 py-1.5 text-[11px] text-[#eef0f4] shadow-lg">
          <span className="truncate font-mono-tabular">{approvalCmd}</span>
          <div className="flex shrink-0 gap-1">
            <button
              type="button"
              onClick={() => setApprovalCmd(null)}
              className="rounded bg-[#22c55e] px-1.5 py-0.5 text-[10px] font-semibold text-[#0b1510]"
            >
              {t('pet.allow')}
            </button>
            <button
              type="button"
              onClick={() => setApprovalCmd(null)}
              className="rounded bg-[#2a2c34] px-1.5 py-0.5 text-[10px] text-[#a1a1aa]"
            >
              {t('pet.deny')}
            </button>
          </div>
        </div>
      )}

      {promptOpen && (
        <form
          onSubmit={sendMiniPrompt}
          className="mb-1 flex w-[248px] items-center gap-1 rounded-xl border border-[var(--dcc-border-strong)] bg-[#18191f]/95 px-2 py-1 shadow-lg"
        >
          <input
            type="text"
            value={promptText}
            onChange={(ev) => setPromptText(ev.target.value)}
            placeholder={t('pet.miniPlaceholder', {
              persona: agentName || t(`personas.${skin}`),
            })}
            className="min-w-0 flex-1 bg-transparent text-[11px] text-[#eef0f4] outline-none placeholder:text-[#7e8390]"
          />
          <button
            type="submit"
            className="grid h-[20px] w-[22px] place-items-center rounded-md bg-[#3b82f6] text-white"
          >
            <ArrowRight size={11} />
          </button>
        </form>
      )}

      {contextMenuOpen && (
        <div className="absolute right-3 top-3 z-40 w-[192px] rounded-xl border border-[var(--dcc-border-strong)] bg-[#18191f]/95 p-1 text-[11px] text-[#eef0f4] shadow-xl">
          <button
            type="button"
            onClick={switchOfficialSkin}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
          >
            <span>{t('pet.switchPersona')}</span>
            <span className="text-[#60a5fa]">
              {t('personas.' + nextVoxySkin(skin))}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setContextMenuOpen(false);
              void openMainWindow();
            }}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
          >
            <span>{t('pet.openWorkbench')}</span>
            <ExternalLink size={11} />
          </button>
          <button
            type="button"
            onClick={() => {
              void emitBuddyEvent({ type: 'status', message: 'pet_closed' });
              void togglePetWindow(false);
            }}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#fca5a5] hover:bg-white/10"
          >
            <span>{t('pet.hidePet')}</span>
            <X size={11} />
          </button>
        </div>
      )}

      <div
        onMouseDown={(ev) => {
          if ((ev.target as HTMLElement).closest('button,input')) return;
          setDraggingPet(true);
          triggerPawTap();
          windowStartDragging();
        }}
        onMouseUp={() => setDraggingPet(false)}
        className="group relative flex w-[252px] flex-col items-center rounded-2xl border border-white/10 bg-[#16171c]/90 px-2.5 pb-2 pt-1.5 shadow-xl backdrop-blur-md"
        data-tauri-drag-region
      >
        <div className="flex w-full items-center justify-between text-[10px] text-[#9ca3af]">
          <span className="inline-flex items-center gap-1 font-medium text-[#eef0f4]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                state === 'failed' ? 'bg-[var(--dcc-failed)]'
                  : state === 'waiting' || approvalCmd ? 'bg-[var(--dcc-deferred)]'
                    : state === 'idle' ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-running)]'
              }`}
            />
            <span>{t(`personas.${skin}`)}</span>
          </span>

          <div className="flex items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={switchOfficialSkin}
              title={t('pet.switchPersona')}
              className="rounded p-1 hover:bg-white/10 hover:text-white"
            >
              <RefreshCw size={10.5} />
            </button>
            <button
              type="button"
              onClick={() => setPromptOpen((v) => !v)}
              title={t('pet.miniChatTitle')}
              className="rounded p-1 hover:bg-white/10 hover:text-white"
            >
              <ChatIcon decorative size={10.5} />
            </button>
            <button
              type="button"
              onClick={togglePin}
              title={t('pet.pinTitle')}
              className={`rounded p-1 hover:bg-white/10 ${
                pinned ? 'text-[#60a5fa]' : 'text-[#9ca3af]'
              }`}
            >
              <PinIcon decorative size={10.5} />
            </button>
            <button
              type="button"
              onClick={() => void openMainWindow()}
              title={t('pet.openWorkbench')}
              className="rounded p-1 hover:bg-white/10 hover:text-white"
            >
              <ExternalLink size={10.5} />
            </button>
            <button
              type="button"
              onClick={() => {
                void emitBuddyEvent({ type: 'status', message: 'pet_closed' });
                void togglePetWindow(false);
              }}
              title={t('pet.hidePet')}
              className="rounded p-1 hover:bg-[#ef4444] hover:text-white"
            >
              <X size={10.5} />
            </button>
          </div>
        </div>

        <div className="h-[124px] w-[228px] cursor-grab active:cursor-grabbing">
          <VoxyDeskScene
            animate={!yieldHidden}
            appearance={approvalCmd ? { ...appearance, state: 'waiting' } : appearance}
            activeKeyIndex={activeKeyIdx}
            leftPawHit={leftHit}
            rightPawHit={rightHit}
            mousePressed={mousePressed}
          />
        </div>

        <div className="mt-0.5 flex w-full items-center justify-between font-mono-tabular text-[9.5px] text-[#8b92a2]">
          <span role="status" className="truncate pr-1">
            {approvalCmd ? t('personaStatus.waiting') : state === 'idle' ? phaseLabel[phase] : t(`personaStatus.${state}`)}
          </span>
          <span className="shrink-0">
            ⌨ {keyCount} · 🖱 {clickCount}
          </span>
        </div>
      </div>
    </div>
  );
}
