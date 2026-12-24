import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AgentInstallPanel,
  type AgentInstallAction,
  type AgentInstallTool,
} from '../../vendor/agent-install-panel/agent-install-panel';
import '../../vendor/agent-install-panel/agent-install-panel.css';
import { listAgentInstallPlans, installAgentViaVx, type AgentInstallPlan, type AgentInstallResult } from '../../api/agentInstall';
import { scanLocalAgents, openExternalUrl } from '../../api/workbenchCommands';
import {
  buildAgentInstallTool,
  reconcileAgentInstallResults,
  withInstallingState,
} from '../../lib/agentInstallViewModel';
import { invalidateAssistantReadiness } from '../../lib/useAssistantReadiness';
import type { DetectedAgent } from '../../types/agent';

function findDetectedAgent(agents: DetectedAgent[], toolId: string): DetectedAgent | undefined {
  return agents.find((agent) => agent.id === toolId);
}

export interface AgentInstallPanelHostProps {
  onAgentsChanged?: (agents: DetectedAgent[]) => void;
  refreshToken?: number;
}

export function AgentInstallPanelHost({ onAgentsChanged, refreshToken }: AgentInstallPanelHostProps) {
  const { t } = useTranslation();
  const [plans, setPlans] = useState<AgentInstallPlan[]>([]);
  const [agents, setAgents] = useState<DetectedAgent[]>([]);
  const [results, setResults] = useState<Record<string, AgentInstallResult>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const onAgentsChangedRef = useRef(onAgentsChanged);
  const refreshGeneration = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    onAgentsChangedRef.current = onAgentsChanged;
  }, [onAgentsChanged]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      refreshGeneration.current += 1;
    };
  }, []);

  const refresh = useCallback(async (clearToolId?: string) => {
    const generation = ++refreshGeneration.current;
    const [nextPlans, nextAgents] = await Promise.all([listAgentInstallPlans(), scanLocalAgents()]);
    if (!mounted.current || generation !== refreshGeneration.current) return;
    setPlans(nextPlans);
    setAgents(nextAgents);
    onAgentsChangedRef.current?.(nextAgents);
    setResults((current) => reconcileAgentInstallResults(current, nextAgents, nextPlans, clearToolId));
  }, []);

  useEffect(() => { void refresh(); }, [refresh, refreshToken]);

  const tools = useMemo(() => plans.map((plan) => {
    const lastResult = results[plan.id];
    const view = buildAgentInstallTool(
      plan,
      findDetectedAgent(agents, plan.id),
      lastResult,
    );
    const localized: AgentInstallTool = {
      ...view,
      statusDetail: view.status === 'conflict' ? t('guidance.install.conflictDetail') : view.statusDetail,
      errorDetail: view.errorDetail && lastResult
        ? t(`guidance.install.errors.${lastResult.status}`, { defaultValue: view.errorDetail })
        : view.errorDetail,
      officialDownloadLabel: view.officialDownloadLabel ? t('guidance.install.officialDownload') : undefined,
    };
    if (!busy.has(plan.id)) return localized;
    return withInstallingState(localized);
  }), [agents, busy, plans, results, t]);

  const onAction = async (action: AgentInstallAction) => {
    const plan = plans.find((item) => item.id === action.toolId);
    if (!plan) return;
    if (action.type === 'copy-install-command' && plan.displayCommand) {
      await navigator.clipboard?.writeText(plan.displayCommand);
      return;
    }
    if (action.type === 'copy-command') {
      const detected = findDetectedAgent(agents, plan.id);
      const command = detected?.executable ?? detected?.managed_executable ?? detected?.preferred_executable ?? plan.managedExecutable ?? plan.displayCommand;
      if (command) await navigator.clipboard?.writeText(command);
      return;
    }
    if (action.type === 'open-official-download') {
      await openExternalUrl(plan.officialUrl);
      return;
    }
    if (action.type === 'recheck') {
      await refresh(plan.id);
      return;
    }
    if (action.type !== 'install' && action.type !== 'retry-install') return;
    if (plan.executionAllowed !== true || busy.has(plan.id)) return;
    setBusy((current) => new Set(current).add(plan.id));
    try {
      const result = await installAgentViaVx(plan.id);
      setResults((current) => ({ ...current, [plan.id]: result }));
      await refresh();
      invalidateAssistantReadiness();
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(plan.id);
        return next;
      });
    }
  };

  return (
    <AgentInstallPanel
      tools={tools}
      onAction={onAction}
      title={t('guidance.install.title')}
      subtitle={t('guidance.install.subtitle')}
      labels={{
        noTools: t('guidance.install.noTools'),
        install: t('guidance.install.install'),
        retryInstall: t('guidance.install.retryInstall'),
        recheck: t('guidance.install.recheck'),
        copyInstallCommand: t('guidance.install.copyInstallCommand'),
        copyCommand: t('guidance.install.copyCommand'),
        officialDownload: t('guidance.install.officialDownload'),
        login: t('guidance.install.login'),
        reportFeedback: t('guidance.install.reportFeedback'),
        runtimeLabel: t('guidance.install.runtimeLabel'),
        nativeRuntime: t('guidance.install.nativeRuntime'),
        vxRuntime: t('guidance.install.vxRuntime'),
        runtimeDetected: t('guidance.install.runtimeDetected'),
        runtimeAvailable: t('guidance.install.runtimeAvailable'),
        runtimeUnavailable: t('guidance.install.runtimeUnavailable'),
        runtimeInvalid: t('guidance.install.runtimeInvalid'),
        runtimeConflict: t('guidance.install.runtimeConflict'),
        configurationPreserved: t('guidance.install.configurationPreserved'),
        configurationMissing: t('guidance.install.configurationMissing'),
        configurationInvalid: t('guidance.install.configurationInvalid'),
        configurationConflict: t('guidance.install.configurationConflict'),
        configurationNotApplicable: t('guidance.install.configurationNotApplicable'),
        signedIn: t('guidance.install.signedIn'),
        loginRequired: t('guidance.install.loginRequired'),
        authenticationNotRequired: t('guidance.install.authenticationNotRequired'),
        authenticationUnknown: t('guidance.install.authenticationUnknown'),
        dependencies: t('guidance.install.dependencies'),
        installCommand: t('guidance.install.installCommand'),
        command: t('guidance.install.command'),
        commandAvailable: t('guidance.install.commandAvailable'),
        commandNewTerminal: t('guidance.install.commandNewTerminal'),
        commandUnavailable: t('guidance.install.commandUnavailable'),
        commandUnknown: t('guidance.install.commandUnknown'),
        pathNotice: t('guidance.install.pathNotice'),
        pathNoticeNewTerminal: t('guidance.install.pathNoticeNewTerminal'),
        progress: t('guidance.install.progress'),
        selected: t('guidance.install.selected'),
        status: {
          checking: t('guidance.install.status.checking'),
          'missing-dependency': t('guidance.install.status.missing-dependency'),
          'not-installed': t('guidance.install.status.not-installed'),
          installable: t('guidance.install.status.installable'),
          installing: t('guidance.install.status.installing'),
          'install-failed': t('guidance.install.status.install-failed'),
          installed: t('guidance.install.status.installed'),
          'login-required': t('guidance.install.status.login-required'),
          'invalid-config': t('guidance.install.status.invalid-config'),
          conflict: t('guidance.install.status.conflict'),
          unavailable: t('guidance.install.status.unavailable'),
        },
      }}
      testId="first-use-agent-install-panel"
    />
  );
}
