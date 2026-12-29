import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { VOXY_SKINS, type ImBotPlatform, type ModelOptionItem, type VoxySkin } from '../../types/workbench';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronUp,
  Check,
  Copy,
  CornerDownLeft,
  Link2,
  Pencil,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { AssistantAvatar } from '../../components/AssistantAvatar';
import {
  AgentEnginePicker, RuntimeIcon,
  type AgentEngineSelection,
} from '../../components/guidance/AgentEnginePicker';
import { readBotDirectory, readBotModels, validOutgoingWebhook, type BotRuntime } from '../../components/guidance/botRuntime';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { SHARED_IM_CHANNEL_PLATFORMS } from '../../utils/feedManager';
import './createBot.css';

const PLATFORM_SHORT: Record<ImBotPlatform, string> = {
  feishu: '飞书',
  dingtalk: '钉钉',
  wecom: '企微',
  wechat: '微信',
  webhook: 'Webhook',
};

export function PlatformPill({ platform }: { platform: ImBotPlatform }) {
  const { t } = useTranslation();
  const labelMap: Record<ImBotPlatform, string> = {
    feishu: t('bots.platformFeishu'),
    dingtalk: t('bots.platformDingtalk'),
    wecom: t('bots.platformWecom'),
    wechat: t('bots.platformWechat'),
    webhook: t('bots.platformWebhook'),
  };
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--dcc-secondary)]">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-connected)]" />
      <span>{labelMap[platform] || platform}</span>
    </span>
  );
}

// Presets only describe the job. The chosen chat runtime and its model stay independent.
const BOT_PRESETS = [
  { id: 'studio', name: 'guidance.createBot.presetLead', description: 'guidance.createBot.presetLeadDesc',
    avatar: 'fold', instructions: 'Coordinate scene checks and asset handoffs across applications. Summarize unresolved issues.' },
  { id: 'rig', name: 'agents.presetMayaCloth', description: 'agents.presetMayaClothDesc',
    avatar: 'rig', instructions: 'Inspect rig hierarchies, skin weights, cloth simulation caches and animation handoffs.' },
  { id: 'fx', name: 'agents.presetHoudiniFx', description: 'agents.presetHoudiniFxDesc',
    avatar: 'param', instructions: 'Review procedural networks, simulation settings and export integrity.' },
  { id: 'qa', name: 'agents.presetPipelineQa', description: 'agents.presetPipelineQaDesc',
    avatar: 'code', instructions: 'Audit polygon counts, normals, UVs and material bindings. Report each issue with a reproducible check.' },
] as const;

type Directory = { status: 'loading' | 'ready' | 'offline'; choices: BotRuntime[] };
type OutgoingPlatform = ImBotPlatform | 'none';

export function CreateSpecialistAgentModal() {
  const open = useWorkbenchStore(state => state.specialistModalOpen);
  const online = useWorkbenchStore(state => state.cuemeshOnline);
  const revision = useWorkbenchStore(state => state.liveRosterRevision);
  useOverlayOcclusion(open);
  if (!open) return null;
  const connection = cuemeshClient.getConnectionRevision();
  return <CreateBotForm key={connection} connection={connection}
    online={online && (revision === undefined || revision === connection)} />;
}

function CreateBotForm({ connection, online }: { connection: number; online: boolean }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState<VoxySkin>('fold');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [avatars, setAvatars] = useState(false);
  const [presets, setPresets] = useState(false);
  const [engines, setEngines] = useState(true);
  const [channel, setChannel] = useState(false);
  const [bindPlatform, setBindPlatform] = useState<OutgoingPlatform>('none');
  const [botName, setBotName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [directory, setDirectory] = useState<Directory>({ status: 'loading', choices: [] });
  const [selection, setSelection] = useState<AgentEngineSelection | null>(null);
  const [catalog, setCatalog] = useState<{ owner: BotRuntime; rows: ModelOptionItem[] | null } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const manualCheck = useRef(false);
  const [error, setError] = useState<'reviewSelection' | 'createFailed' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const id = useId();
  const current = () => {
    const state = useWorkbenchStore.getState();
    return state.specialistModalOpen && connection === cuemeshClient.getConnectionRevision() &&
      (state.liveRosterRevision === undefined || state.liveRosterRevision === connection);
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const canRead = current() && (online || manualCheck.current);
    manualCheck.current = false;
    setDirectory({ choices: [], status: canRead ? 'loading' : 'offline' });
    setCatalog(null);
    if (!canRead) return;
    void readBotDirectory(signal).then(({ choices, preferred }) => {
      if (signal.aborted || !current()) return;
      setDirectory({ choices, status: 'ready' });
      setSelection(previous => {
        if (previous) return choices.some(item => item.templateId === previous.templateId && item.status === 'ready')
          ? previous : null;
        return preferred ? { templateId: preferred.templateId } : null;
      });
    }, () => {
      if (!signal.aborted && current()) setDirectory({ choices: [], status: 'offline' });
    });
    return () => controller.abort();
  }, [online, refresh, connection]);

  const selected = directory.choices.find(choice => choice.status === 'ready' && choice.templateId === selection?.templateId);
  useEffect(() => {
    if (!selected) return;
    if (!selected.offersModels) {
      setCatalog({ owner: selected, rows: [] });
      return;
    }
    const controller = new AbortController();
    const receive = (rows: ModelOptionItem[] | null) => {
      if (!controller.signal.aborted && current()) setCatalog({ owner: selected, rows });
    };
    void readBotModels(selected, controller.signal).then(receive, () => receive(null));
    return () => controller.abort();
  }, [connection, selected]);

  useEffect(() => {
    setSubmitting(false);
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [connection, online]);

  const activeCatalog = selected && catalog?.owner === selected ? catalog : null;
  const models = activeCatalog?.rows ?? [];
  const modelsLoading = !!selected && !activeCatalog;
  const model = selection?.model;
  const modelValid = !model || models.some(item => item.value === model);
  const outgoing = bindPlatform !== 'none';
  const channelValid = !outgoing || (SHARED_IM_CHANNEL_PLATFORMS.some(item => item.id === bindPlatform)
    && !!botName.trim() && validOutgoingWebhook(webhookUrl));
  const canCreate = !!name.trim() && !!selected && modelValid && channelValid && !submitting;

  // A refresh must never silently replace a withdrawn model with a default.
  useEffect(() => {
    if (selected && !modelsLoading && !modelValid) {
      setSelection(null);
      setEngines(true);
      setError('reviewSelection');
    }
  }, [selected, modelsLoading, modelValid]);
  const available = directory.choices.some(choice => choice.status === 'ready');
  const runtimeLabel = t('guidance.createBot.runtime', 'Chat assistant');
  const summary = selected ? [selected.name || runtimeLabel, modelValid && (model || selected.defaultModel)].filter(Boolean).join(' · ')
    : directory.status === 'loading' ? t('guidance.createBot.checking', 'Checking availability…')
    : directory.status === 'offline' ? t('guidance.createBot.disconnected', 'Disconnected')
    : available ? t('guidance.createBot.chooseRuntime', 'Choose a chat assistant')
    : t('guidance.createBot.unavailable', 'Unavailable');

  function close() {
    if (!inFlight.current) useWorkbenchStore.getState().setSpecialistModalOpen(false);
  }

  function reload() {
    if (inFlight.current || !current()) return;
    setError(null);
    setDirectory({ choices: [], status: 'loading' });
    manualCheck.current = true;
    setRefresh(count => count + 1);
  }

  async function runCreate() {
    if (!canCreate || !selected || inFlight.current || !current()) return;
    const controller = new AbortController();
    const { signal } = controller;
    inFlight.current = controller;
    let validated = false;
    setSubmitting(true);
    setError(null);
    try {
      // Recheck admission and an explicit model against the same authenticated connection.
      const { choices } = await readBotDirectory(signal);
      if (signal.aborted || !current()) return;
      const live = choices.find(item => item.templateId === selected.templateId && item.status === 'ready');
      const allowed = live && live.binding === selected.binding && (model
        ? (await readBotModels(live, signal)).some(row => row.value === model)
        : live.defaultModel === selected.defaultModel);
      if (signal.aborted || !current()) return;
      if (!live || !allowed) {
        setDirectory({ choices, status: 'ready' });
        setSelection(null);
        setEngines(true);
        setError('reviewSelection');
        return;
      }
      validated = true;
      const input: Parameters<ReturnType<typeof useWorkbenchStore.getState>['createSpecialistAgent']>[0] = {
        templateId: live.templateId, name: name.trim(), avatar,
        description: description.trim(), instructions: instructions.trim(),
        ...(model && { model }),
        ...(outgoing && { bindPlatform, botName: botName.trim(), webhookUrl: webhookUrl.trim() }),
      };
      const created = await useWorkbenchStore.getState().createSpecialistAgent(input);
      if (created && connection === cuemeshClient.getConnectionRevision()) {
        useGuidanceStore.getState().markChecklistFlag('createdSpecialist');
      } else if (!signal.aborted && current()) setError('createFailed');
    } catch {
      if (!signal.aborted && current()) {
        if (!validated) {
          setDirectory({ choices: [], status: 'offline' });
          setEngines(true);
        }
        setError('createFailed');
      }
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        if (!signal.aborted) setSubmitting(false);
      }
    }
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (avatars) setAvatars(false);
        else if (presets) setPresets(false);
        else close();
      } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) void runCreate();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const platforms: Record<ImBotPlatform, string> = {
    wecom: t('bots.platformWecom'), wechat: t('bots.platformWechat'), feishu: t('bots.platformFeishu'),
    dingtalk: t('bots.platformDingtalk'), webhook: t('bots.platformWebhook'),
  };

  return (
    <div data-testid="create-specialist-modal" role="dialog" aria-modal="true"
      aria-labelledby="create-bot-modal-title" className="dcc-create-bot-backdrop"
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="dcc-create-bot dcc-modal-sheen" aria-busy={submitting}>
        <header>
          <h2 id="create-bot-modal-title">{t('guidance.createBot.title')}</h2>
          <button type="button" disabled={submitting} onClick={close} aria-label={t('guidance.common.close')}>
            <X size={16} aria-hidden />
          </button>
        </header>
        <form ref={formRef} id="create-specialist-bot-form" className="dcc-scroll-thin"
          onSubmit={event => { event.preventDefault(); void runCreate(); }}>
          <fieldset disabled={submitting}>
            <div className="dcc-create-bot-identity">
              <button type="button" className="dcc-create-bot-avatar" aria-expanded={avatars}
                onClick={() => setAvatars(open => !open)} aria-label={t('guidance.createBot.changeAvatar')}>
                <AssistantAvatar skin={avatar} size={36} animate={false} />
                <span><Pencil size={11} aria-hidden /></span>
              </button>
              <div>
                <input autoFocus required data-testid="create-bot-name-input" value={name}
                  onChange={event => setName(event.target.value)} aria-label={t('agents.nameLabel')}
                  placeholder={t('guidance.createBot.namePlaceholder')} />
                <input value={description} onChange={event => setDescription(event.target.value)}
                  aria-label={t('agents.descLabel')} placeholder={t('guidance.createBot.subtitlePlaceholder')} />
              </div>
            </div>
            {avatars && <div className="dcc-create-bot-avatars">
              {VOXY_SKINS.map(skin => <button type="button" key={skin} aria-pressed={skin === avatar}
                onClick={() => { setAvatar(skin); setAvatars(false); }}>
                <AssistantAvatar skin={skin} size={22} animate={false} />
                <span className="min-w-0 truncate">{t('personas.' + skin)}</span>
              </button>)}
            </div>}
            {presets && <div className="dcc-create-bot-presets" data-testid="create-bot-presets">
              {BOT_PRESETS.map(preset => <button type="button" key={preset.id}
                onClick={() => {
                  setName(t(preset.name));
                  setDescription(t(preset.description));
                  setInstructions(preset.instructions);
                  setAvatar(preset.avatar);
                  setPresets(false);
                }}>
                <AssistantAvatar skin={preset.avatar} size={24} animate={false} />
                <span className="min-w-0"><strong>{t(preset.name)}</strong><small>{t(preset.description)}</small></span>
              </button>)}
            </div>}
            <textarea rows={3} value={instructions} onChange={event => setInstructions(event.target.value)}
              aria-label={t('agents.instructionsLabel')} placeholder={t('guidance.createBot.instructionsPlaceholder')} />

            <div className="dcc-create-bot-runtime">
              <label htmlFor={id + '-runtime'}>{runtimeLabel}</label>
              <button type="button" id={id + '-runtime'} data-testid="create-bot-engine-trigger"
                className="dcc-create-bot-trigger" aria-expanded={engines} aria-controls={engines ? id + '-picker' : undefined}
                onClick={() => setEngines(open => !open)}>
                {selected && <RuntimeIcon choice={selected} />}
                <span className="min-w-0 flex-1 truncate" title={summary}>{summary}</span>
                {engines ? <ChevronUp size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
              </button>
              {engines && <div id={id + '-picker'}>
                <AgentEnginePicker value={selection} choices={directory.choices} status={directory.status}
                  models={models} modelsLoading={modelsLoading} modelsFailed={activeCatalog?.rows === null}
                  disabled={submitting} onRefresh={reload}
                  onChange={next => {
                    if (next.templateId !== selection?.templateId) setCatalog(null);
                    setSelection(next);
                    setError(null);
                  }} />
              </div>}
            </div>

            <div className="dcc-create-bot-channel">
              <button type="button" className="dcc-create-bot-trigger" aria-expanded={channel}
                aria-controls={channel ? id + '-outgoing' : undefined} data-testid="create-bot-outgoing"
                onClick={() => setChannel(open => !open)}>
                <Link2 size={15} aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {t('guidance.createBot.outgoing', 'Send to an external channel (optional)')}
                  {bindPlatform !== 'none' && ' · ' + platforms[bindPlatform]}
                </span>
                {channel ? <ChevronUp size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
              </button>
              {channel && <div id={id + '-outgoing'} className="dcc-create-bot-outgoing">
                <select value={bindPlatform} aria-label={t('guidance.createBot.outgoing', 'Send to an external channel (optional)')}
                  onChange={event => {
                    setBindPlatform(event.target.value as OutgoingPlatform);
                    setWebhookUrl('');
                    setBotName('');
                  }}>
                  <option value="none">{t('guidance.createBot.noOutgoing', 'No external channel')}</option>
                  {SHARED_IM_CHANNEL_PLATFORMS.map(platform =>
                    <option key={platform.id} value={platform.id}>{platforms[platform.id]}</option>)}
                </select>
                {outgoing && <>
                  <small>{t('guidance.createBot.outgoingHelp', 'The webhook only sends messages. Receiving messages and automatic replies require separate setup.')}</small>
                  <label>{t('bots.botNameLabel')}
                    <input data-testid="create-bot-channel-name" value={botName} required
                      onChange={event => setBotName(event.target.value)} />
                  </label>
                  <label>{t('guidance.createBot.webhook', 'Outgoing webhook URL')}
                    <input data-testid="create-bot-webhook" type="password" inputMode="url" autoComplete="off"
                      spellCheck={false} value={webhookUrl} required onChange={event => setWebhookUrl(event.target.value)} />
                  </label>
                </>}
              </div>}
              {!channelValid && <small role="status">
                {t('guidance.createBot.bindingRequired', 'Enter a bot name and a valid HTTPS webhook URL.')}
              </small>}
            </div>
            {error && <p role="alert">{error === 'reviewSelection'
              ? t('guidance.createBot.reviewSelection', 'Available options changed. Choose again.')
              : t('guidance.createBot.createFailed', 'Couldn’t create the bot. Check the current settings.')}</p>}
          </fieldset>
        </form>
        <footer>
          <button type="button" aria-expanded={presets} disabled={submitting}
            onClick={() => {
              if (!presets) formRef.current?.scrollTo?.({ top: 0 });
              setPresets(open => !open);
            }}>
            <span className="min-w-0 truncate">{t('guidance.createBot.pickTemplate')}</span>
          </button>
          <button type="submit" form="create-specialist-bot-form" disabled={!canCreate} data-testid="create-bot-submit-btn">
            <span>{t(submitting ? 'guidance.createBot.creating' : 'guidance.createBot.createBtn')}</span>
            <kbd>Ctrl <CornerDownLeft size={11} aria-hidden /></kbd>
          </button>
        </footer>
      </div>
    </div>
  );
}

export { AgentBotBindingDrawer } from './AgentBotBindingDrawer';
