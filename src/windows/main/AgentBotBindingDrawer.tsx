import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link2, Plus, Trash2, X } from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { listWechatInstallations, listWecomInstallations } from '../../api/ecosystemClient';
import { isLocalSessionReview } from '../../api/runReview';
import { getCueMeshHostStatus } from '../../api/workbenchCommands';
import { resolveCueMeshOrigin, resolveLocalStudioBridgeOrigin, usesManagedCueMeshOrigin } from '../../platform/platformAdapter';
import { validOutgoingWebhook } from '../../components/guidance/botRuntime';
import { SurfaceIconButton } from '../../components/ui/WorkspacePrimitives';
import { buddyName } from '../../lib/buddyIdentity';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { isComposingKey } from '../../lib/useResultNavigation';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { BotChannelBinding, ImBotPlatform } from '../../types/workbench';
import { SHARED_IM_CHANNEL_PLATFORMS as platforms } from '../../utils/feedManager';
import { WeChatBindingPanel } from './integrations/WeChatBindingPanel';
import { WeComBindingPanel } from './integrations/WeComBindingPanel';
import './agentBotBindingDrawer.css';

// Discovery and local cache entries can both have generated callback URLs.
// Neither a URL nor an auto-reply preference proves an authorized incoming route.
function bindingLabel(row: BotChannelBinding) {
  if (row.lastStatus === 'local_only') return 'bots.im.localOnly';
  if (row.lastStatus === 'unconfigured') return 'bots.im.unconfigured';
  if (!row.enabled) return 'bots.im.disabled';
  if (row.cuemeshChannelId) return 'bots.im.managed';
  return row.autoReply === false ? 'bots.im.outboundOnly' : 'bots.im.unverified';
}

// Deletion takes just an ID and native code trims it. A malformed or duplicate
// ID must not select another agent's channel.
function ownedBindings(bindings: BotChannelBinding[], agentId: string) {
  const counts = new Map<string, number>();
  for (const row of bindings) {
    const id = row.id.trim();
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return bindings.filter(row => row.agentId === agentId && row.id && counts.get(row.id) === 1 &&
    platforms.some(item => item.id === row.platform));
}

function currentOwner(agentId: string, connection: number) {
  const state = useWorkbenchStore.getState();
  if (state.botDrawerAgentId !== agentId || cuemeshClient.getConnectionRevision() !== connection ||
      (state.liveRosterRevision !== undefined && state.liveRosterRevision !== connection) ||
      state.cuemeshAgents.filter(agent => agent.id === agentId).length !== 1) return null;
  return state;
}

type Pairing = 'wechat' | 'wecom';
type Workbench = ReturnType<typeof useWorkbenchStore.getState>;

function pairingRestriction(state: Workbench, agentId: string, connection: number) {
  const agent = state.cuemeshAgents.find(row => row.id === agentId);
  if (agentId !== state.leadAgentId || agent?.isLead !== true ||
      [agent.role, agent.type, agent.profile].includes('specialist')) return 'bots.pair.primaryOnly';
  const access = agent as { read_only?: boolean; can_edit?: boolean; enabled?: boolean };
  if (access.read_only === true || access.can_edit === false || access.enabled === false ||
      state.bootstrapPhase !== 'ready' || !state.cuemeshOnline || state.liveRosterRevision !== connection) {
    return 'bots.pair.localOnly';
  }
}

// The installation client tries all three origins. A fallback must never
// forward a local pairing request to a different service.
function managedPairingOrigin(connection: number) {
  const base = cuemeshClient.getBaseUrl();
  return connection === cuemeshClient.getConnectionRevision() && usesManagedCueMeshOrigin(base) &&
    !cuemeshClient.getAuthHeaders().Authorization && base === cuemeshClient.getStudioBridgeUrl() &&
    base === resolveCueMeshOrigin() && base === resolveLocalStudioBridgeOrigin() ? base : null;
}

async function supportsPairing(kind: Pairing, agentId: string) {
  const info = kind === 'wechat' ? await listWechatInstallations(agentId) : await listWecomInstallations(agentId);
  if (info?.scan_install_supported !== true || !Array.isArray(info.installations)) return false;
  if (kind === 'wecom' && (('install_supported' in info && info.install_supported !== true) ||
      ('official_qc_source_configured' in info && info.official_qc_source_configured !== true))) return false;
  return info.installations.every(item => item?.agent_id === agentId);
}

function ownsEscape(dialog: HTMLDialogElement, key: KeyboardEvent) {
  const modal = dialog.ownerDocument?.activeElement?.closest?.('dialog:modal');
  if (modal && modal !== dialog) return false;
  // A nested picker or dialog gets its own Escape, including across shadow roots.
  const path = key.composedPath?.() ?? [];
  for (const target of path) {
    if (target === dialog) return true;
    const control = target as HTMLInputElement;
    if (control.tagName === 'DIALOG' || control.tagName === 'SELECT' ||
        control.getAttribute?.('aria-modal') === 'true') return false;
    if (control.tagName === 'INPUT' && (control.list ||
        ['color', 'date', 'datetime-local', 'file', 'month', 'time', 'week'].includes(control.type))) return false;
  }
  // React can bubble a portal event even when this dialog is outside its DOM path.
  return path.length === 0;
}

interface Owner {
  agentId: string;
  connection: number;
}

export function AgentBotBindingDrawer() {
  const agentId = useWorkbenchStore(state => state.botDrawerAgentId);
  const revision = useWorkbenchStore(state => state.liveRosterRevision);
  useOverlayOcclusion(!!agentId);
  if (!agentId) return null;
  const connection = cuemeshClient.getConnectionRevision();
  return <BindingDialog key={connection + ':' + agentId} agentId={agentId} connection={connection}
    currentRoster={revision === undefined || revision === connection} />;
}

function BindingDialog({ agentId, connection, currentRoster }: Owner & { currentRoster: boolean }) {
  const { t } = useTranslation();
  const title = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const lead = useWorkbenchStore(state => state.leadAgentId);
  const primaryName = useWorkbenchStore(state => state.runtimeConfig?.agentName);
  const roster = useWorkbenchStore(state => state.cuemeshAgents);
  const bindings = useWorkbenchStore(state => state.botBindings);
  const close = () => useWorkbenchStore.getState().setBotDrawerAgentId(null);
  const matches = roster.filter(agent => agent.id === agentId);
  const verified = currentRoster && matches.length === 1;
  const agentName = agentId === lead ? buddyName(primaryName?.trim() || matches[0]?.name)
    : matches[0]?.name?.trim() || agentId;
  const [refresh, setRefresh] = useState<'loading' | 'failed' | 'ready'>('loading');
  const removalPending = useRef(false);
  const [removing, setRemoving] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [platform, setPlatform] = useState<ImBotPlatform>('feishu');
  const [bridge, setBridge] = useState(false);
  const restriction = useWorkbenchStore(state => pairingRestriction(state, agentId, connection));
  const origin = verified && !restriction ? managedPairingOrigin(connection) : null;
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [check, setCheck] = useState<'idle' | 'checking' | 'failed'>('idle');
  const pending = useRef<{ kind: Pairing } | null>(null);
  const wechatButton = useRef<HTMLButtonElement>(null);
  const wecomButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<Pairing | null>(null);
  const busy = saving || removing || refresh === 'loading' || check === 'checking';

  useEffect(() => {
    setPairing(null);
    setCheck('idle');
    return () => { pending.current = null; };
  }, [origin]);

  useEffect(() => {
    if (!pairing && check !== 'checking' && returnFocus.current) {
      const trigger = returnFocus.current === 'wechat' ? wechatButton : wecomButton;
      trigger.current?.focus();
      returnFocus.current = null;
    }
  }, [pairing, check]);

  async function startPairing(kind: Pairing) {
    if (!origin || pending.current || busy || pairing || !ref.current) return;
    const current = () => {
      const state = currentOwner(agentId, connection);
      return !!state && !pairingRestriction(state, agentId, connection) && managedPairingOrigin(connection) === origin;
    };
    if (!current()) return;
    const request = { kind };
    pending.current = request;
    returnFocus.current = kind;
    setCheck('checking');
    // Both existing panels start a QR flow on mount. Only read capabilities
    // for the requested platform after verifying the local host.
    const host = await getCueMeshHostStatus().catch(() => null);
    if (pending.current !== request) return;
    const supported = current() && isLocalSessionReview(host, origin) &&
      await supportsPairing(kind, agentId).catch(() => false);
    if (pending.current !== request) return;
    pending.current = null;
    if (!supported || !current()) {
      setCheck('failed');
      return;
    }
    setCheck('idle');
    setBridge(false);
    setPairing(request.kind);
  }

  function dismissTop() {
    if (!pairing && !pending.current) return close();
    pending.current = null;
    setCheck('idle');
    setPairing(null);
  }

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const doc = dialog.ownerDocument;
    const opener = doc?.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => {
      // Close while still connected so the browser can restore focus first.
      dialog.close();
      if (opener?.isConnected && opener !== doc.body && doc.activeElement === doc.body) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    void useWorkbenchStore.getState().refreshBotBindings().then(
      result => { if (active) setRefresh(result === 'unavailable' ? 'failed' : 'ready'); },
      () => { if (active) setRefresh('failed'); },
    );
    return () => { active = false; };
  }, []);

  const rows = ownedBindings(bindings, agentId);

  async function remove(id: string) {
    const state = currentOwner(agentId, connection);
    if (!state || busy || removalPending.current) return;
    const row = ownedBindings(state.botBindings, agentId).find(item => item.id === id);
    if (!row || row.cuemeshChannelId) return;
    removalPending.current = true;
    setRemoving(true);
    setRemoveFailed(false);
    try {
      await state.deleteBotBinding(id);
      setRemoveFailed(useWorkbenchStore.getState().botBindings.some(row => row.id === id));
    } catch {
      setRemoveFailed(true);
    } finally {
      removalPending.current = false;
      setRemoving(false);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby={title} className="dcc-im-drawer"
      onCancel={event => {
        if (event.defaultPrevented || event.target !== ref.current) return;
        event.preventDefault();
        event.stopPropagation();
        dismissTop();
      }}
      onClick={event => { if (event.currentTarget === event.target) close(); }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.defaultPrevented ||
            !ref.current || !ownsEscape(ref.current, event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !isComposingKey(event) && event.keyCode !== 229) dismissTop();
      }}>
      <div className="dcc-im-content">
        <header>
          <Link2 size={17} aria-hidden />
          <h2 id={title} className="min-w-0 flex-1">
            {t('bots.im.title')}
            {verified && <span className="block truncate" title={agentName}>{agentName}</span>}
          </h2>
          <SurfaceIconButton title={t('guidance.common.close')} onClick={close}><X size={16} aria-hidden /></SurfaceIconButton>
        </header>
        {origin && pairing ? (
          <div className="dcc-im-pairing dcc-scroll-thin">
            <button autoFocus type="button" data-testid="im-pair-back" onClick={dismissTop}>
              {t('bots.pair.back')}
            </button>
            {pairing === 'wechat'
              ? <WeChatBindingPanel agentId={agentId} agentName={agentName} />
              : <WeComBindingPanel agentId={agentId} agentName={agentName} />}
          </div>
        ) : <div className="dcc-im-body dcc-scroll-thin">
          {!verified ? <p role="alert">{t('bots.im.unavailable')}</p> : <>
            <section aria-busy={refresh === 'loading' || removing}>
              {refresh === 'loading' ? <p role="status">{t('bots.im.loading')}</p>
                : refresh === 'failed' ? <p role="alert">{t('bots.im.loadFailed')}</p> : <>
                  <h3>{t('bots.boundChannelsHeader', { count: rows.length })}</h3>
                  {!rows.length && <p>{t('bots.im.noBindings')}</p>}
                  {rows.map(row => <div key={row.id} className="dcc-im-channel">
                    <div className="min-w-0 flex-1">
                      <strong className="block truncate" title={row.botName}>{row.botName}</strong>
                      <p>{t('bots.im.' + row.platform)} · {t(bindingLabel(row))}</p>
                    </div>
                    {!row.cuemeshChannelId &&
                      <SurfaceIconButton title={t('bots.deleteBtn')} disabled={busy} onClick={() => void remove(row.id)}>
                        <Trash2 size={15} aria-hidden />
                      </SurfaceIconButton>}
                  </div>)}
                  {removeFailed && <p role="alert">{t('bots.im.removeFailed')}</p>}
                </>}
            </section>
            <section aria-busy={check === 'checking'}>
              <h3>{t('bots.pair.incoming')}</h3>
              {!origin ? <p>{t(restriction ?? 'bots.pair.localOnly')}</p> : <>
                <p>{t('bots.pair.help')}</p>
                <div className="dcc-im-platforms">
                  <button ref={wechatButton} type="button" disabled={busy} data-testid="im-pair-wechat" onClick={() => void startPairing('wechat')}>
                    {t('bots.pair.wechat')}
                  </button>
                  <button ref={wecomButton} type="button" disabled={busy} data-testid="im-pair-wecom" onClick={() => void startPairing('wecom')}>
                    {t('bots.pair.wecom')}
                  </button>
                </div>
                {check === 'checking' && <p role="status">{t('bots.pair.checking')}</p>}
                {check === 'failed' && <p role="alert">{t('bots.pair.unavailable')}</p>}
              </>}
            </section>
            <section>
              <h3>{t('bots.im.outgoing')}</h3>
              <div className="dcc-im-platforms" role="group" aria-label={t('bots.im.outgoing')}>
                {platforms.map(item => <button key={item.id} type="button" aria-pressed={platform === item.id}
                  data-testid={'bot-channel-tab-' + item.id} disabled={busy} onClick={() => {
                    if (item.id === platform) return;
                    setBridge(false);
                    setPlatform(item.id);
                  }}>
                  {t('bots.im.' + item.id)}
                </button>)}
              </div>
              {platform === 'wechat' && !bridge ? <>
                <p>{t('bots.pair.bridgeHelp')}</p>
                <button type="button" className="dcc-im-bridge" data-testid="im-bridge" disabled={busy}
                  onClick={() => setBridge(true)}>{t('bots.pair.bridge')}</button>
              </> : <>
                <p>{t('bots.im.' + platform + 'Help')}</p>
                <OutgoingForm key={platform} platform={platform} agentId={agentId} agentName={agentName}
                  connection={connection} busy={busy} setSaving={setSaving} />
              </>}
            </section>
          </>}
        </div>}
      </div>
    </dialog>
  );
}

interface FormProps extends Owner {
  agentName: string;
  platform: ImBotPlatform;
  busy: boolean;
  setSaving: (saving: boolean) => void;
}

function OutgoingForm({ agentId, agentName, connection, platform, busy, setSaving }: FormProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [result, setResult] = useState<'saving' | 'saved' | 'saveFailed' | null>(null);
  const pending = useRef(false);
  const signing = platforms.some(item => item.id === platform && item.supportsSignature);
  const webhookUrl = url.trim();
  const secretSign = secret.trim();
  const fallback = agentName + ' · ' + t('bots.im.' + platform);
  const botName = name.trim() || fallback;
  // URL normalizes away an empty userinfo delimiter. Reject it at the authority boundary too.
  const validUrl = validOutgoingWebhook(webhookUrl) && !/^https:\/\/[^/?#]*@/i.test(webhookUrl);
  const privateName = /https?:\/\//i.test(botName) || (!!secretSign && botName.includes(secretSign));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || busy || !validUrl || privateName) return;
    const state = currentOwner(agentId, connection);
    if (!state) return;
    pending.current = true;
    setSaving(true);
    setResult('saving');
    try {
      const saved = await state.saveBotBinding({
        agentId, platform, botName, webhookUrl, enabled: true, autoReply: false,
        ...(signing && secretSign ? { secretSign } : {}),
      });
      if (saved === true) {
        setName('');
        setUrl('');
        setSecret('');
        setResult('saved');
      } else setResult('saveFailed');
    } catch {
      setResult('saveFailed');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} autoComplete="off" aria-busy={result === 'saving'} onChange={() => setResult(null)}>
      <label>{t('bots.botNameLabel')}
        <input data-testid="im-name" value={name} placeholder={fallback} disabled={busy}
          aria-invalid={privateName} onChange={event => setName(event.target.value)} />
      </label>
      {privateName && <p role="alert">{t('bots.im.privateName')}</p>}
      <label>{t('bots.im.url')}
        <input data-testid="im-url" type="password" autoComplete="off" inputMode="url" spellCheck={false}
          disabled={busy} required value={url} aria-invalid={!!url && !validUrl} onChange={event => setUrl(event.target.value)} />
      </label>
      {!!url && !validUrl && <p role="alert">{t('bots.im.invalidUrl')}</p>}
      {signing && <label>{t('bots.im.signingKey')}
        <input data-testid="im-signing-key" type="password" autoComplete="off" spellCheck={false}
          disabled={busy} value={secret} onChange={event => setSecret(event.target.value)} />
      </label>}
      <p>{t('bots.im.saveHint')}</p>
      {result && result !== 'saving' && <p role={result === 'saved' ? 'status' : 'alert'}>{t('bots.im.' + result)}</p>}
      <button type="submit" data-testid="im-save" disabled={busy || !validUrl || privateName}>
        <Plus size={15} aria-hidden />{t(result === 'saving' ? 'bots.im.saving' : 'bots.saveBindingBtn')}
      </button>
    </form>
  );
}
