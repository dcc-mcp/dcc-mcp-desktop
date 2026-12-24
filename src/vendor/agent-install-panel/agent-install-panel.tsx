"use client";

import { useId, type ReactNode } from "react";

export type AgentInstallStatus =
  | "checking"
  | "missing-dependency"
  | "not-installed"
  | "installable"
  | "installing"
  | "install-failed"
  | "installed"
  | "login-required"
  | "invalid-config"
  | "conflict"
  | "unavailable";

export type AgentInstallSource = "native" | "vx";

export type AgentInstallRuntimeOptionState =
  | "detected"
  | "available"
  | "unavailable"
  | "invalid"
  | "conflict";

export type AgentInstallConfigurationState =
  | "preserved"
  | "missing"
  | "invalid"
  | "conflict"
  | "not-applicable";

export type AgentInstallAuthenticationState =
  | "signed-in"
  | "required"
  | "not-required"
  | "unknown";

export type AgentInstallCommandAvailability =
  | "available"
  | "new-terminal"
  | "unavailable"
  | "unknown";

export type AgentInstallDependencyStatus =
  | "available"
  | "missing"
  | "installing"
  | "installed"
  | "failed";

export type AgentInstallEnvironmentNoticeKind = "path-not-configured" | "new-terminal";

export interface AgentInstallEnvironmentNotice {
  kind: AgentInstallEnvironmentNoticeKind;
  detail?: string;
}

export interface AgentInstallDependency {
  id: string;
  name: string;
  status: AgentInstallDependencyStatus;
  source?: AgentInstallSource;
  detail?: string;
}

export interface AgentInstallRuntimeOption {
  source: AgentInstallSource;
  state: AgentInstallRuntimeOptionState;
  label?: string;
  detail?: string;
  configuration?: AgentInstallConfigurationState;
  authentication?: AgentInstallAuthenticationState;
  commandAvailability?: AgentInstallCommandAvailability;
}

export interface AgentInstallRuntime {
  /** The host-controlled source currently bound to the session. */
  selectedSource?: AgentInstallSource | null;
  /** Keep native before VX when presenting these options to make the fallback explicit. */
  options: readonly AgentInstallRuntimeOption[];
}

export interface AgentInstallToolCapabilities {
  canInstall?: boolean;
  canRetry?: boolean;
  canRecheck?: boolean;
  canCopyCommand?: boolean;
  canOpenOfficialDownload?: boolean;
  canOpenLogin?: boolean;
  canReportFeedback?: boolean;
  canSelectRuntime?: boolean;
}

export type AgentInstallActionType =
  | "install"
  | "retry-install"
  | "recheck"
  | "copy-install-command"
  | "copy-command"
  | "open-official-download"
  | "open-login"
  | "select-native"
  | "select-vx"
  | "report-feedback";

export type AgentInstallAction = {
  type: AgentInstallActionType;
  toolId: string;
};

export interface AgentInstallTool {
  id: string;
  name: string;
  summary?: string;
  status: AgentInstallStatus;
  statusDetail?: string;
  errorDetail?: string;
  progress?: number;
  runtime?: AgentInstallRuntime;
  dependencies?: readonly AgentInstallDependency[];
  installCommand?: string;
  command?: string;
  commandAvailability?: AgentInstallCommandAvailability;
  environmentNotice?: AgentInstallEnvironmentNotice;
  /** The host owns this official destination. The panel never renders an untrusted href. */
  officialDownloadLabel?: string;
  capabilities?: AgentInstallToolCapabilities;
  icon?: ReactNode;
}

export interface AgentInstallStatusLabels {
  checking: string;
  "missing-dependency": string;
  "not-installed": string;
  installable: string;
  installing: string;
  "install-failed": string;
  installed: string;
  "login-required": string;
  "invalid-config": string;
  conflict: string;
  unavailable: string;
}

export interface AgentInstallPanelLabels {
  title: string;
  subtitle: string;
  noTools: string;
  status: AgentInstallStatusLabels;
  install: string;
  retryInstall: string;
  recheck: string;
  copyInstallCommand: string;
  copyCommand: string;
  officialDownload: string;
  login: string;
  reportFeedback: string;
  runtimeLabel: string;
  nativeRuntime: string;
  vxRuntime: string;
  runtimeDetected: string;
  runtimeAvailable: string;
  runtimeUnavailable: string;
  runtimeInvalid: string;
  runtimeConflict: string;
  configurationPreserved: string;
  configurationMissing: string;
  configurationInvalid: string;
  configurationConflict: string;
  configurationNotApplicable: string;
  signedIn: string;
  loginRequired: string;
  authenticationNotRequired: string;
  authenticationUnknown: string;
  dependencies: string;
  installCommand: string;
  command: string;
  commandAvailable: string;
  commandNewTerminal: string;
  commandUnavailable: string;
  commandUnknown: string;
  pathNotice: string;
  pathNoticeNewTerminal: string;
  progress: string;
  selected: string;
}

export const DEFAULT_AGENT_INSTALL_PANEL_LABELS: AgentInstallPanelLabels = {
  title: "Tool setup",
  subtitle: "Check local runtimes and install only what the host allows.",
  noTools: "No tools were provided by the host.",
  status: {
    checking: "Checking",
    "missing-dependency": "Missing dependency",
    "not-installed": "Not installed",
    installable: "Ready to install",
    installing: "Installing",
    "install-failed": "Install failed",
    installed: "Installed",
    "login-required": "Login required",
    "invalid-config": "Configuration needs attention",
    conflict: "Runtime conflict",
    unavailable: "Unavailable",
  },
  install: "Install",
  retryInstall: "Retry",
  recheck: "Recheck",
  copyInstallCommand: "Copy install command",
  copyCommand: "Copy command",
  officialDownload: "Official download",
  login: "Sign in",
  reportFeedback: "Report an issue",
  runtimeLabel: "Runtime",
  nativeRuntime: "Native runtime",
  vxRuntime: "VX managed",
  runtimeDetected: "Detected",
  runtimeAvailable: "Available",
  runtimeUnavailable: "Unavailable",
  runtimeInvalid: "Needs attention",
  runtimeConflict: "Conflict",
  configurationPreserved: "Configuration preserved",
  configurationMissing: "Configuration missing",
  configurationInvalid: "Configuration needs attention",
  configurationConflict: "Configuration conflict",
  configurationNotApplicable: "No configuration required",
  signedIn: "Signed in",
  loginRequired: "Login required",
  authenticationNotRequired: "Login not required",
  authenticationUnknown: "Login status not checked",
  dependencies: "Dependencies",
  installCommand: "Install command",
  command: "Command",
  commandAvailable: "Available",
  commandNewTerminal: "New terminal required",
  commandUnavailable: "Unavailable",
  commandUnknown: "Not checked",
  pathNotice: "Environment notice",
  pathNoticeNewTerminal: "Open a new terminal to use this command.",
  progress: "Install progress",
  selected: "Selected",
};

export interface AgentInstallPanelProps {
  tools: readonly AgentInstallTool[];
  onAction?: (action: AgentInstallAction) => void;
  title?: string;
  subtitle?: string;
  labels?: Partial<Omit<AgentInstallPanelLabels, "status">> & {
    status?: Partial<AgentInstallStatusLabels>;
  };
  className?: string;
  testId?: string;
}

function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

function clampProgress(value: number | undefined): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value as number));
}

function sourceLabel(source: AgentInstallSource, labels: AgentInstallPanelLabels): string {
  return source === "native" ? labels.nativeRuntime : labels.vxRuntime;
}

function sourceStateLabel(
  state: AgentInstallRuntimeOptionState,
  labels: AgentInstallPanelLabels,
): string {
  switch (state) {
    case "detected":
      return labels.runtimeDetected;
    case "available":
      return labels.runtimeAvailable;
    case "unavailable":
      return labels.runtimeUnavailable;
    case "invalid":
      return labels.runtimeInvalid;
    case "conflict":
      return labels.runtimeConflict;
  }
}

function configurationLabel(
  state: AgentInstallConfigurationState | undefined,
  labels: AgentInstallPanelLabels,
): string | undefined {
  switch (state) {
    case "preserved":
      return labels.configurationPreserved;
    case "missing":
      return labels.configurationMissing;
    case "invalid":
      return labels.configurationInvalid;
    case "conflict":
      return labels.configurationConflict;
    case "not-applicable":
      return labels.configurationNotApplicable;
    default:
      return undefined;
  }
}

function authenticationLabel(
  state: AgentInstallAuthenticationState | undefined,
  labels: AgentInstallPanelLabels,
): string | undefined {
  switch (state) {
    case "signed-in":
      return labels.signedIn;
    case "required":
      return labels.loginRequired;
    case "not-required":
      return labels.authenticationNotRequired;
    case "unknown":
      return labels.authenticationUnknown;
    default:
      return undefined;
  }
}

function commandAvailabilityLabel(
  availability: AgentInstallCommandAvailability | undefined,
  labels: AgentInstallPanelLabels,
): string | undefined {
  switch (availability) {
    case "available":
      return labels.commandAvailable;
    case "new-terminal":
      return labels.commandNewTerminal;
    case "unavailable":
      return labels.commandUnavailable;
    case "unknown":
      return labels.commandUnknown;
    default:
      return undefined;
  }
}

function dependencyStatusLabel(status: AgentInstallDependencyStatus): string {
  switch (status) {
    case "available":
      return "Available";
    case "missing":
      return "Missing";
    case "installing":
      return "Installing";
    case "installed":
      return "Installed";
    case "failed":
      return "Failed";
  }
}

function canAction(tool: AgentInstallTool, capability: keyof AgentInstallToolCapabilities): boolean {
  if (tool.capabilities && capability in tool.capabilities) {
    return tool.capabilities[capability] === true;
  }
  switch (capability) {
    case "canInstall":
      return tool.status === "installable" || tool.status === "not-installed" || tool.status === "missing-dependency";
    case "canRetry":
      return tool.status === "install-failed";
    case "canRecheck":
      return tool.status !== "installing";
    case "canCopyCommand":
      return Boolean(tool.installCommand || tool.command);
    case "canOpenOfficialDownload":
      return Boolean(tool.officialDownloadLabel);
    case "canOpenLogin":
      return tool.status === "login-required";
    case "canReportFeedback":
      return tool.status === "install-failed" || tool.status === "invalid-config" || tool.status === "conflict" || tool.status === "unavailable";
    case "canSelectRuntime":
      return (tool.runtime?.options.length ?? 0) > 1;
  }
}

function actionTypeForRuntime(source: AgentInstallSource): AgentInstallActionType {
  return source === "native" ? "select-native" : "select-vx";
}

function orderRuntimeOptions(options: readonly AgentInstallRuntimeOption[]): AgentInstallRuntimeOption[] {
  return [...options].sort((left, right) => Number(right.source === "native") - Number(left.source === "native"));
}

function actionButton(
  tool: AgentInstallTool,
  action: AgentInstallActionType,
  label: string,
  onAction: AgentInstallPanelProps["onAction"],
  testId: string,
  primary = false,
) {
  return (
    <button
      type="button"
      className="av-agent-install-action"
      data-primary={primary ? "true" : undefined}
      data-testid={testId}
      onClick={() => onAction?.({ type: action, toolId: tool.id })}
    >
      {label}
    </button>
  );
}

function renderRuntimeOption(
  tool: AgentInstallTool,
  option: AgentInstallRuntimeOption,
  labels: AgentInstallPanelLabels,
  onAction: AgentInstallPanelProps["onAction"],
  canSelect: boolean,
) {
  const selected = tool.runtime?.selectedSource === option.source;
  const configuration = configurationLabel(option.configuration, labels);
  const authentication = authenticationLabel(option.authentication, labels);
  const commandAvailability = commandAvailabilityLabel(option.commandAvailability, labels);
  return (
    <button
      type="button"
      className="av-agent-install-runtime-option"
      data-selected={selected ? "true" : "false"}
      data-source={option.source}
      data-state={option.state}
      data-testid={`runtime-${option.source}`}
      role="radio"
      aria-checked={selected}
      disabled={!canSelect || option.state === "unavailable"}
      onClick={() => onAction?.({ type: actionTypeForRuntime(option.source), toolId: tool.id })}
    >
      <span className="av-agent-install-runtime-option-head">
        <strong>{option.label ?? sourceLabel(option.source, labels)}</strong>
        <span className="av-agent-install-badge" data-tone={option.state}>
          {sourceStateLabel(option.state, labels)}
        </span>
      </span>
      {option.detail && <span className="av-agent-install-muted">{option.detail}</span>}
      <span className="av-agent-install-meta">
        {configuration && <span>{configuration}</span>}
        {authentication && <span>{authentication}</span>}
        {commandAvailability && <span>{commandAvailability}</span>}
      </span>
    </button>
  );
}

function renderTool(
  tool: AgentInstallTool,
  labels: AgentInstallPanelLabels,
  onAction: AgentInstallPanelProps["onAction"],
  headingId: string,
) {
  const statusLabel = labels.status[tool.status];
  const commandValue = tool.installCommand ?? tool.command;
  const copyAction = tool.installCommand ? "copy-install-command" : "copy-command";
  const copyTestId = tool.installCommand ? "action-copy-install-command" : "action-copy-command";
  const copyLabel = tool.installCommand ? labels.copyInstallCommand : labels.copyCommand;
  const canSelect = canAction(tool, "canSelectRuntime");
  const progress = clampProgress(tool.progress);
  const availability = commandAvailabilityLabel(tool.commandAvailability, labels);
  const runtimeOptions = tool.runtime ? orderRuntimeOptions(tool.runtime.options) : [];

  return (
    <article
      className="av-agent-install-tool"
      data-status={tool.status}
      data-testid="agent-install-tool"
      data-tool-id={tool.id}
      aria-labelledby={`${headingId}-${tool.id}`}
    >
      <header className="av-agent-install-tool-head">
        <div className="av-agent-install-tool-title">
          {tool.icon && <span className="av-agent-install-tool-icon" aria-hidden="true">{tool.icon}</span>}
          <div>
            <h3 id={`${headingId}-${tool.id}`}>{tool.name}</h3>
            {tool.summary && <p>{tool.summary}</p>}
          </div>
        </div>
        <span className="av-agent-install-status" data-status={tool.status} role="status" aria-live="polite">
          <span className="av-agent-install-status-dot" aria-hidden="true" />
          {statusLabel}
        </span>
      </header>

      {(tool.statusDetail || tool.errorDetail) && (
        <div className={joinClasses("av-agent-install-message", tool.errorDetail && "av-agent-install-message-error")} role={tool.errorDetail ? "alert" : undefined}>
          {tool.errorDetail ?? tool.statusDetail}
        </div>
      )}

      {tool.progress !== undefined && tool.status === "installing" && (
        <div className="av-agent-install-progress">
          <div className="av-agent-install-progress-head">
            <span>{labels.progress}</span>
            <span>{progress}%</span>
          </div>
          <div className="av-agent-install-progress-track" role="progressbar" aria-label={labels.progress} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <div className="av-agent-install-progress-fill" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}

      {tool.runtime && runtimeOptions.length > 0 && (
        <section className="av-agent-install-runtime" aria-label={labels.runtimeLabel}>
          <div className="av-agent-install-section-head">
            <h4>{labels.runtimeLabel}</h4>
            {tool.runtime.selectedSource && <span className="av-agent-install-muted">{labels.selected}: {sourceLabel(tool.runtime.selectedSource, labels)}</span>}
          </div>
          <div className="av-agent-install-runtime-options" role="radiogroup" aria-label={labels.runtimeLabel}>
            {runtimeOptions.map((option) => (
              <div key={option.source}>
                {renderRuntimeOption(tool, option, labels, onAction, canSelect)}
              </div>
            ))}
          </div>
        </section>
      )}

      {tool.dependencies && tool.dependencies.length > 0 && (
        <section className="av-agent-install-dependencies" aria-label={labels.dependencies}>
          <h4>{labels.dependencies}</h4>
          <ul>
            {tool.dependencies.map((dependency) => (
              <li key={dependency.id} data-dependency-id={dependency.id}>
                <span className="av-agent-install-dependency-main">
                  <strong>{dependency.name}</strong>
                  {dependency.detail && <span className="av-agent-install-muted">{dependency.detail}</span>}
                </span>
                <span className="av-agent-install-meta">
                  {dependency.source && <span>{dependency.source === "vx" ? labels.vxRuntime : labels.nativeRuntime}</span>}
                  <span data-dependency-status={dependency.status}>{dependencyStatusLabel(dependency.status)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {commandValue && (
        <section className="av-agent-install-command" aria-label={tool.installCommand ? labels.installCommand : labels.command}>
          <div className="av-agent-install-section-head">
            <h4>{tool.installCommand ? labels.installCommand : labels.command}</h4>
            {availability && <span className="av-agent-install-badge" data-tone={tool.commandAvailability}>{availability}</span>}
          </div>
          <div className="av-agent-install-command-frame">
            <code>{commandValue}</code>
            {canAction(tool, "canCopyCommand") && actionButton(tool, copyAction, copyLabel, onAction, copyTestId)}
          </div>
        </section>
      )}

      {tool.environmentNotice && (
        <div className="av-agent-install-notice" role="note">
          <strong>{labels.pathNotice}</strong>
          <span>{tool.environmentNotice.detail ?? (tool.environmentNotice.kind === "new-terminal" ? labels.pathNoticeNewTerminal : "PATH was not changed by this panel.")}</span>
        </div>
      )}

      <footer className="av-agent-install-actions">
        {canAction(tool, "canInstall") && actionButton(tool, "install", labels.install, onAction, "action-install", true)}
        {canAction(tool, "canRetry") && actionButton(tool, "retry-install", labels.retryInstall, onAction, "action-retry-install", true)}
        {canAction(tool, "canOpenLogin") && actionButton(tool, "open-login", labels.login, onAction, "action-open-login", true)}
        {canAction(tool, "canOpenOfficialDownload") && actionButton(tool, "open-official-download", tool.officialDownloadLabel ?? labels.officialDownload, onAction, "action-open-official-download")}
        {canAction(tool, "canRecheck") && actionButton(tool, "recheck", labels.recheck, onAction, "action-recheck")}
        {canAction(tool, "canReportFeedback") && actionButton(tool, "report-feedback", labels.reportFeedback, onAction, "action-report-feedback")}
      </footer>
    </article>
  );
}

/**
 * Controlled multi-tool setup surface. The host owns discovery, installation,
 * command execution, environment changes, credentials, and permissions.
 */
export function AgentInstallPanel({
  tools,
  onAction,
  title,
  subtitle,
  labels: overrides,
  className,
  testId = "agent-install-panel",
}: AgentInstallPanelProps) {
  const headingId = useId();
  const labels: AgentInstallPanelLabels = {
    ...DEFAULT_AGENT_INSTALL_PANEL_LABELS,
    ...overrides,
    status: { ...DEFAULT_AGENT_INSTALL_PANEL_LABELS.status, ...overrides?.status },
  };

  return (
    <section className={joinClasses("av-agent-install-panel", className)} data-testid={testId} aria-labelledby={headingId}>
      <header className="av-agent-install-panel-head">
        <div>
          <h2 id={headingId}>{title ?? labels.title}</h2>
          <p>{subtitle ?? labels.subtitle}</p>
        </div>
        <span className="av-agent-install-panel-count" aria-label={`${tools.length} tools`}>
          {tools.length}
        </span>
      </header>
      {tools.length === 0 ? (
        <p className="av-agent-install-empty">{labels.noTools}</p>
      ) : (
        <div className="av-agent-install-list" role="list">
          {tools.map((tool) => (
            <div key={tool.id} role="listitem">
              {renderTool(tool, labels, onAction, headingId)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
