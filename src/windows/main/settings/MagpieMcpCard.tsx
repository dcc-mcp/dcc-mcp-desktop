import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Layers } from 'lucide-react';
import { extractCloudRelayNodePrefix, resolveCueMeshOrigin } from '../../../platform/platformAdapter';

// This card describes the configured CueMesh endpoint, never a login link.
// Only a bare service origin or the standard relay prefix may be copied.
function artifactEndpoint(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        /[?#\\\s]/.test(raw)) return null;
    const prefix = url.pathname.replace(/\/$/, '');
    if (prefix && extractCloudRelayNodePrefix(prefix) !== prefix) return null;
    return url.origin + prefix + '/mcp';
  } catch {
    return null;
  }
}

export function MagpieMcpCard({ onOpenMagpie }: { onOpenMagpie?: () => void }) {
  const endpoint = artifactEndpoint(resolveCueMeshOrigin());
  // Discard pending clipboard results and confirmations when connections change.
  return <ArtifactSettings key={endpoint} endpoint={endpoint} onOpenMagpie={onOpenMagpie} />;
}

function ArtifactSettings({
  endpoint,
  onOpenMagpie,
}: {
  endpoint: string | null;
  onOpenMagpie?: () => void;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const snippet = endpoint && JSON.stringify({
    mcpServers: { 'cuemesh-artifacts': { type: 'http', url: endpoint } },
  }, null, 2);
  const copied = status === 'copied';

  const copyConfig = async () => {
    if (!endpoint || !snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  };

  return (
    <section className="min-w-0 space-y-3 rounded-2xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 text-sm leading-relaxed text-[var(--dcc-text)]">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Layers size={16} aria-hidden="true" className="shrink-0" />
        {t('cueMeshArtifacts.title')}
      </h2>
      <p className="text-[var(--dcc-secondary)]">{t('cueMeshArtifacts.description')}</p>
      {snippet ? (
        <div className="space-y-2 rounded-xl bg-[var(--dcc-canvas)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>Streamable HTTP · Stdio <code>cuemesh mcp</code></span>
            <button type="button" onClick={() => void copyConfig()}
              className="inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 hover:border-[var(--dcc-border-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              <span aria-live="polite">{t(copied ? 'cueMeshArtifacts.copied' : 'cueMeshArtifacts.copy')}</span>
            </button>
          </div>
          <pre className="overflow-x-auto font-mono-tabular text-xs leading-relaxed text-[var(--dcc-secondary)]">{snippet}</pre>
          {status === 'failed' && <p role="status">{t('cueMeshArtifacts.copyFailed')}</p>}
        </div>
      ) : <p role="status">{t('cueMeshArtifacts.invalid')}</p>}
      <p className="text-[var(--dcc-secondary)]">{t('cueMeshArtifacts.help')}</p>
      {onOpenMagpie && (
        <a
          href="#magpie"
          onClick={(event) => {
            event.preventDefault();
            onOpenMagpie();
          }}
          className="inline-flex h-[34px] items-center gap-2 rounded-lg bg-[var(--dcc-ink-btn)] px-3 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
        >
          在右侧内嵌 Magpie 工作页
        </a>
      )}
    </section>
  );
}
