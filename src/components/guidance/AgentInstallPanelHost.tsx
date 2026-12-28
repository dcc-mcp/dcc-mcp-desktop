import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  AgentInstallPanel,
  type AgentInstallAction,
  type AgentInstallTool,
} from '../../vendor/agent-install-panel/agent-install-panel';
import '../../vendor/agent-install-panel/agent-install-panel.css';
import './agentInstall.css';
import IntegrationIcon from '../IntegrationIcon';
import { agentBrandMark } from '../agentBrandMarks';
import { agentInstallCopy } from './agentInstallCopy';
import { invalidateAgentScan } from '../../api/tauriCommands';
import { listAgentInstallPlans, installAgentViaVx, type AgentInstallPlan, type AgentInstallResult } from '../../api/agentInstall';
import { scanLocalAgents, openExternalUrl } from '../../api/workbenchCommands';
import {
  buildAgentInstallTool,
  findDetectedAgent,
  installToolId,
  installationRows,
  reconcileAgentInstallResults,
  withInstallingState,
  type AgentInstallToolModel,
} from '../../lib/agentInstallViewModel';
import { invalidateAssistantReadiness } from '../../lib/useAssistantReadiness';
import type { DetectedAgent } from '../../types/agent';

export interface AgentInstallPanelHostProps {
  onAgentsChanged?: (agents: DetectedAgent[]) => void;
  renderConnections?: (canSuggestInstall: (id: string) => boolean) => ReactNode;
  renderVerification?: (id: string) => ReactNode;
  refreshToken?: number;
}

type Discovery = {
  generation: number;
  phase: 'checking' | 'complete' | 'incomplete';
  plans: AgentInstallPlan[];
  agents: DetectedAgent[];
};

type InventoryTool = AgentInstallTool & Pick<AgentInstallToolModel, 'evidence'>;

function DetectedOverview({ tools, onAction, renderVerification, revealCommand }: {
  tools: InventoryTool[];
  onAction: (action: AgentInstallAction) => void;
  renderVerification?: AgentInstallPanelHostProps['renderVerification'];
  revealCommand: (id: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = agentInstallCopy(i18n?.language);
  const heading = useId();
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <section aria-labelledby={heading} data-testid="first-use-agent-install-panel" className="dcc-agent-overview">
      <div role="status">
        <h2 id={heading}>{copy.found} <span>{tools.length}</span></h2>
        <p>{copy.note}</p>
      </div>
      <div className="dcc-agent-grid">
        {tools.map((tool, index) => {
          const open = expanded === tool.id;
          const details = `${heading}-details-${index}`;
          return (
            <article key={tool.id} data-testid="agent-install-tool" data-tool-id={tool.id} data-status={tool.status}>
              <h3>
                <button type="button" className="dcc-agent-toggle" aria-expanded={open} aria-controls={details}
                  onClick={() => { setExpanded(open ? null : tool.id); revealCommand(null); }}>
                  <span className="dcc-agent-mark" aria-hidden="true">{tool.icon}</span>
                  <span className="dcc-agent-name" title={tool.name}>{tool.name}</span>
                  {(tool.evidence === 'managed' || tool.status === 'conflict') && (
                    <span className="dcc-agent-managed" title={copy.evidence.managed}>VX</span>
                  )}
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
              </h3>
              <div id={details} hidden={!open}>
                {open && (
                  <div className="dcc-agent-details">
                    <p>{tool.summary}</p>
                    {!['node', 'nodejs', 'node.js', 'npm'].includes(installToolId(tool.id)) &&
                      renderVerification?.(installToolId(tool.id))}
                    {tool.statusDetail && <p>{tool.statusDetail}</p>}
                    {tool.capabilities?.canCopyCommand && (
                      <label className="dcc-agent-inventory-disclosure">
                        <input type="checkbox" data-testid="agent-install-show-commands" checked={!!tool.command}
                          onChange={event => revealCommand(event.target.checked ? tool.id : null)} />
                        {copy.commands}
                      </label>
                    )}
                    {tool.command && (
                      <>
                        <code>{tool.command}</code>
                        <button type="button" data-testid="action-copy-command"
                          onClick={() => onAction({ type: 'copy-command', toolId: tool.id })}>
                          {t('guidance.install.copyCommand')}
                        </button>
                      </>
                    )}
                    {tool.capabilities?.canRecheck && (
                      <button type="button" data-testid="action-recheck"
                        onClick={() => onAction({ type: 'recheck', toolId: tool.id })}>
                        {t('guidance.install.recheck')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export function AgentInstallPanelHost({
  onAgentsChanged, renderConnections, renderVerification, refreshToken,
}: AgentInstallPanelHostProps) {
  const { t, i18n } = useTranslation();
  const copy = agentInstallCopy(i18n?.language);
  const [scan, setScan] = useState<Discovery>({ generation: 0, phase: 'checking', plans: [], agents: [] });
  const [results, setResults] = useState<Record<string, AgentInstallResult>>({});
  const [showInstallCommands, setShowInstallCommands] = useState(false);
  const [visibleCommandId, setVisibleCommandId] = useState<string | null>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const installing = useRef(new Set<string>());
  const onAgentsChangedRef = useRef(onAgentsChanged);
  const refreshGeneration = useRef(0);

  useEffect(() => { onAgentsChangedRef.current = onAgentsChanged; }, [onAgentsChanged]);

  const refresh = useCallback(async (clearToolId?: string) => {
    const generation = ++refreshGeneration.current;
    setActionFailed(false);
    setVisibleCommandId(null);
    // The native scan deduplicates concurrent requests. A recheck must start a new one.
    if (generation > 1) invalidateAgentScan();
    setScan(current => ({ ...current, phase: 'checking' }));
    const [catalogue, local] = await Promise.allSettled([listAgentInstallPlans(), scanLocalAgents()]);
    if (generation !== refreshGeneration.current) return false;
    const plans = catalogue.status === 'fulfilled' ? catalogue.value : [];
    const agents = local.status === 'fulfilled' ? local.value : [];
    const complete = catalogue.status === 'fulfilled' && agents.length > 0;
    setScan({ generation, phase: complete ? 'complete' : 'incomplete', plans, agents });
    if (agents.length) onAgentsChangedRef.current?.(agents);
    if (complete) setResults(current => reconcileAgentInstallResults(current, agents, plans, clearToolId));
    return true;
  }, []);

  useEffect(() => {
    void refresh();
    return () => { refreshGeneration.current += 1; };
  }, [refresh, refreshToken]);

  const tools = useMemo(() => installationRows(scan.plans, scan.agents).map(plan => {
    const result = results[plan.id];
    const model = buildAgentInstallTool(plan, findDetectedAgent(scan.agents, plan.id), result);
    const id = installToolId(model.id);
    const configured = model.configured && model.evidence !== 'configuration';
    const summary = [copy.evidence[model.evidence], configured && copy.configured].filter(Boolean).join(' · ');
    const localized: InventoryTool = {
      ...model,
      name: model.evidence === 'prerequisite' ? 'Node.js + npm'
        : id === 'node' && plan.support ? model.name : agentBrandMark(id)?.label ?? model.name,
      icon: <IntegrationIcon kind="agent" integrationId={id} size={20} />,
      summary,
      // The shared panel renders runtime choices as radios. This host cannot switch runtimes.
      runtime: undefined,
      installCommand: showInstallCommands ? model.installCommand : undefined,
      command: visibleCommandId === plan.id ? model.command : undefined,
      statusDetail: model.status === 'conflict' ? copy.conflict : undefined,
      errorDetail: model.errorDetail && result
        ? t(`guidance.install.errors.${result.status}`, { defaultValue: model.errorDetail })
        : undefined,
      officialDownloadLabel: model.officialDownloadLabel ? t('guidance.install.officialDownload') : undefined,
    };
    return busy.has(plan.id) ? withInstallingState(localized) : localized;
  }), [busy, copy, results, scan, showInstallCommands, visibleCommandId, t]);

  const dispatch = async (action: AgentInstallAction) => {
    const tool = tools.find(item => item.id === action.toolId);
    if (!tool || scan.generation !== refreshGeneration.current || installing.current.has(tool.id)) return;
    if (action.type === 'recheck') {
      await refresh(tool.id);
      return;
    }
    if (action.type === 'copy-command' || action.type === 'copy-install-command') {
      const command = action.type === 'copy-command' ? tool.command : tool.installCommand;
      if (command && tool.capabilities?.canCopyCommand) await navigator.clipboard.writeText(command);
      return;
    }
    const plan = scan.plans.find(item => item.id === tool.id);
    if (!plan || scan.phase !== 'complete') return;
    if (action.type === 'open-official-download' && tool.capabilities?.canOpenOfficialDownload) {
      await openExternalUrl(plan.officialUrl);
      return;
    }
    const permitted = (action.type === 'install' && tool.capabilities?.canInstall) ||
      (action.type === 'retry-install' && tool.capabilities?.canRetry);
    if (!permitted || plan.executionAllowed !== true) return;
    installing.current.add(plan.id);
    setBusy(new Set(installing.current));
    try {
      const result = await installAgentViaVx(plan.id);
      if (refreshGeneration.current !== scan.generation) return;
      setResults(current => ({ ...current, [plan.id]: result }));
      if (await refresh()) invalidateAssistantReadiness();
    } finally {
      installing.current.delete(plan.id);
      setBusy(new Set(installing.current));
    }
  };

  const onAction = async (action: AgentInstallAction) => {
    if (scan.generation !== refreshGeneration.current) return;
    setActionFailed(false);
    try {
      await dispatch(action);
    } catch {
      if (scan.generation === refreshGeneration.current) setActionFailed(true);
    }
  };

  const labels = {
    noTools: t('guidance.install.noTools'),
    install: t('guidance.install.install'),
    retryInstall: t('guidance.install.retryInstall'),
    recheck: t('guidance.install.recheck'),
    copyInstallCommand: t('guidance.install.copyInstallCommand'),
    copyCommand: t('guidance.install.copyCommand'),
    officialDownload: t('guidance.install.officialDownload'),
    installCommand: t('guidance.install.installCommand'),
    command: t('guidance.install.command'),
    status: {
      checking: t('guidance.install.status.checking'),
      'not-installed': copy.missing,
      installable: t('guidance.install.status.installable'),
      installing: t('guidance.install.status.installing'),
      'install-failed': t('guidance.install.status.install-failed'),
      installed: copy.detected,
      conflict: t('guidance.install.status.conflict'),
      unavailable: copy.unverified,
    },
  };
  const found: InventoryTool[] = [];
  const other: AgentInstallTool[] = [];
  for (const tool of tools) {
    if (tool.status === 'installed' || tool.status === 'conflict') found.push(tool);
    else other.push(tool);
  }
  const checking = scan.phase === 'checking';
  const failed = scan.phase === 'incomplete';
  const limited = scan.plans.some(plan => plan.searchLimited) ||
    scan.agents.some(agent => agent.detected_from?.includes('limited search'));
  const canSuggestInstall = (id: string) => {
    if (checking || failed || limited) return false;
    const key = installToolId(id);
    const tool = tools.find(item => installToolId(item.id) === key);
    return !tool || (tool.evidence === 'absent' && tool.status !== 'installing');
  };
  const otherPanel = (
    <>
      {other.some(tool => tool.capabilities?.canCopyCommand) && (
        <label className="dcc-agent-inventory-disclosure">
          <input type="checkbox" data-testid="agent-install-show-install-commands" checked={showInstallCommands}
            onChange={event => setShowInstallCommands(event.target.checked)} />
          {copy.commands}
        </label>
      )}
      <AgentInstallPanel className="dcc-agent-install" tools={other} onAction={onAction}
        labels={labels} title={found.length ? copy.other : t('guidance.install.title')}
        subtitle={found.length ? '' : copy.note}
        testId={found.length ? 'agent-install-other-tools' : 'first-use-agent-install-panel'} />
    </>
  );

  const inventory = (
    <div className="dcc-agent-inventory" aria-busy={checking}>
      {checking && <p role="status">{labels.status.checking}</p>}
      {actionFailed && <p role="alert" className="text-[var(--dcc-failed)]">{t('guidance.assistant.choiceFailed')}</p>}
      {!checking && (failed || limited || !tools.length) && (
        <div className="dcc-agent-inventory-notice" role="status">
          <span>{failed ? copy.failed : limited ? copy.limited : copy.empty}</span>
          <button type="button" data-testid="agent-install-recheck" onClick={() => void refresh()}>
            {labels.recheck}
          </button>
        </div>
      )}
      {!checking && found.length > 0 && (
        <DetectedOverview tools={found} onAction={onAction} renderVerification={renderVerification}
          revealCommand={setVisibleCommandId} />
      )}
      {!checking && !failed && other.length > 0 && (
        found.length ? (
          <details className="dcc-agent-inventory-more">
            <summary>
              {copy.other} ({other.length})
              <span className="dcc-agent-supported-names">
                {other.map(tool => <span key={tool.id}>{tool.name}</span>)}
              </span>
            </summary>
            {otherPanel}
          </details>
        ) : otherPanel
      )}
    </div>
  );

  return (
    <>
      {renderConnections?.(canSuggestInstall)}
      {inventory}
    </>
  );
}
