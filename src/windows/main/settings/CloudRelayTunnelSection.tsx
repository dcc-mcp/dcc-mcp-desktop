import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cloud, Globe, KeyRound, RefreshCw } from 'lucide-react';
import {
  getCloudRelayStatus,
  reconnectCloudRelay,
  updateCloudRelayConfig,
} from '../../../api/artifactsClient';
import type { RelayStatusSnapshot } from '../../../types/artifacts';

interface CloudRelayTunnelSectionProps {
  onStatusChange?: (status: RelayStatusSnapshot) => void;
}

export function CloudRelayTunnelSection({ onStatusChange }: CloudRelayTunnelSectionProps) {
  const { t } = useTranslation();
  const [relay, setRelay] = useState<RelayStatusSnapshot | null>(null);
  const [relayUrlInput, setRelayUrlInput] = useState('');
  const [relayTokenInput, setRelayTokenInput] = useState('');
  const [nodeLabelInput, setNodeLabelInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadRelay = useCallback(async () => {
    try {
      const snap = await getCloudRelayStatus();
      setRelay(snap);
      onStatusChange?.(snap);
      setRelayUrlInput((prev) => prev || snap.relay_url || '');
      setNodeLabelInput((prev) => prev || snap.node_label || '');
      setErrorMsg(null);
    } catch {
      // CueMesh temporarily offline or running older daemon without /api/v1/relay/status
    }
  }, [onStatusChange]);

  useEffect(() => {
    void loadRelay();
    const timer = window.setInterval(() => {
      void loadRelay();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [loadRelay]);

  const handleSave = async (nextEnabled?: boolean) => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const updated = await updateCloudRelayConfig({
        enabled: typeof nextEnabled === 'boolean' ? nextEnabled : (relay?.enabled ?? true),
        relay_url: relayUrlInput.trim(),
        relay_token: relayTokenInput.trim() || undefined,
        node_label_override: nodeLabelInput.trim() || undefined,
      });
      setRelay(updated);
      setRelayTokenInput('');
      onStatusChange?.(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : t('cloudRelay.saveError', 'Failed to save Cloud Relay configuration'),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      const snap = await reconnectCloudRelay();
      setRelay(snap);
      onStatusChange?.(snap);
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cloud size={14} className="text-[var(--dcc-text)]" />
          <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
            {t('cloudRelay.title', '4G / 5G Cloud Relay Reverse Tunnel (Zero Public IP)')}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono-tabular text-[10.5px] whitespace-nowrap ${
              relay?.connected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                : relay?.enabled
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                relay?.connected
                  ? 'bg-emerald-400'
                  : relay?.enabled
                    ? 'bg-amber-400'
                    : 'bg-[var(--dcc-muted)]'
              }`}
            />
            {relay?.connected
              ? `${t('cloudRelay.connected', 'Connected')}${typeof relay.last_latency_ms === 'number' ? ` · ${relay.last_latency_ms}ms` : ''}`
              : relay?.enabled
                ? t('cloudRelay.connecting', 'Connecting')
                : t('cloudRelay.disabled', 'Disabled')}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {relay?.enabled && (
            <button
              type="button"
              disabled={reconnecting}
              onClick={() => void handleReconnect()}
              className="inline-flex h-[27px] shrink-0 items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] whitespace-nowrap text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] disabled:opacity-50"
            >
              <RefreshCw size={11} className={reconnecting ? 'animate-spin' : ''} />
              <span>{t('cloudRelay.reconnect', 'Reconnect')}</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving || (!relay?.enabled && !relayUrlInput.trim())}
            onClick={() => void handleSave(!relay?.enabled)}
            className={`inline-flex h-[27px] shrink-0 items-center rounded-full px-3 text-[11px] font-medium whitespace-nowrap transition-opacity disabled:opacity-50 ${
              relay?.enabled
                ? 'border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)]'
                : 'bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
            }`}
          >
            {relay?.enabled
              ? t('cloudRelay.disableTunnel', 'Disable Relay')
              : t('cloudRelay.enableTunnel', 'Enable Reverse Tunnel')}
          </button>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-[var(--dcc-muted)]">
        {t(
          'cloudRelay.description',
          'Opens an outbound encrypted WebSocket from this workstation to CueMesh Cloud Relay (no router port forwarding required), securely mapping the single-port Web workbench, live SSE stream, and interactive artifacts to /r/{{nodeId}}/.',
          { nodeId: relay?.node_id || 'node_id' },
        )}
      </p>

      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <label className="mb-1 block text-[10.5px] text-[var(--dcc-muted)]">
            {t('cloudRelay.urlLabel', 'Cloud Relay URL (HTTP / HTTPS / WSS)')}
          </label>
          <div className="relative">
            <Globe
              size={12}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
            />
            <input
              value={relayUrlInput}
              onChange={(e) => setRelayUrlInput(e.target.value)}
              placeholder="https://relay.studio.example"
              className="h-[30px] w-full rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] pl-7 pr-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[10.5px] text-[var(--dcc-muted)]">
            {t('cloudRelay.tokenLabel', 'Relay Auth Token')}{' '}
            {relay?.relay_token_configured
              ? t('cloudRelay.tokenSavedHint', '(saved, leave blank to keep)')
              : t('cloudRelay.tokenOptionalHint', '(optional / default HMAC)')}
          </label>
          <div className="relative">
            <KeyRound
              size={12}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
            />
            <input
              type="password"
              value={relayTokenInput}
              onChange={(e) => setRelayTokenInput(e.target.value)}
              placeholder={relay?.relay_token_configured ? '••••••••••••' : 'CUEMESH_TOKEN'}
              className="h-[30px] w-full rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] pl-7 pr-2.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
            />
          </div>
        </div>

        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <label className="mb-1 block text-[10.5px] text-[var(--dcc-muted)]">
              {t('cloudRelay.nodeLabel', 'Workstation Node Alias')}
            </label>
            <input
              value={nodeLabelInput}
              onChange={(e) => setNodeLabelInput(e.target.value)}
              placeholder={t('cloudRelay.nodePlaceholder', 'Primary DCC Workstation')}
              className="h-[30px] w-full rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
            />
          </div>
          <button
            type="button"
            disabled={saving || !relayUrlInput.trim()}
            onClick={() => void handleSave()}
            className="inline-flex h-[30px] shrink-0 items-center rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] disabled:opacity-50"
          >
            {t('cloudRelay.save', 'Save')}
          </button>
        </div>
      </div>

      {relay?.public_mobile_url && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1.5 text-[11px]">
          <span className="text-[var(--dcc-muted)]">
            {t('cloudRelay.publicEntry', 'Public Mobile Entry:')}
          </span>
          <code className="truncate font-mono-tabular text-[var(--dcc-text)]">
            {relay.public_mobile_url}
          </code>
        </div>
      )}

      {(errorMsg || relay?.last_error) && !relay?.connected && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 font-mono-tabular text-[11px] text-amber-300">
          {errorMsg || relay?.last_error}
        </div>
      )}
    </div>
  );
}
