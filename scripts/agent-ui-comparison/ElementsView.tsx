import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessageNotSentError,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { PatchDiff } from "@pierre/diffs/react";
import Check from "lucide-react/icons/check";
import ChevronRight from "lucide-react/icons/chevron-right";
import Copy from "lucide-react/icons/copy";
import FileDiff from "lucide-react/icons/file-diff";
import Info from "lucide-react/icons/info";
import Terminal from "lucide-react/icons/terminal";
import X from "lucide-react/icons/x";
import { useMemo, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { DccCard } from "./DccCard";

type Activity = {
  id?: string;
  kind: "tool" | "command" | "diff";
  status: string;
  command?: string;
  cwd?: string;
  output?: string;
  error?: string;
  exitCode?: number;
  name?: string;
  input?: string;
  path?: string;
  patch?: string;
};

function activityOf(metadata: unknown): Activity[] {
  const value = (metadata as { custom?: { activities?: unknown } } | undefined)?.custom?.activities;
  return Array.isArray(value) ? value.filter((item): item is Activity => Boolean(item && typeof item === "object" && "kind" in item)) : [];
}

function CommandCard({ activity }: { activity: Activity }) {
  const [open, setOpen] = useState(false);
  const running = activity.status === "running" || activity.status === "pending";
  return <section className="elements-tool-card">
    <button type="button" className="elements-tool-card__summary" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <span className="card-icon"><Terminal size={14} aria-hidden="true" /></span>
      <span className="elements-tool-card__copy"><strong>{running ? "Running command" : "Ran command"}</strong><small>{activity.command}</small></span>
      <span className={running ? "card-status card-status--running" : "card-status card-status--complete"}>{activity.status}</span>
      <ChevronRight size={14} className={open ? "chevron chevron--open" : "chevron"} aria-hidden="true" />
    </button>
    {open && <div className="elements-tool-card__details">
      <code className="command-line"><span aria-hidden="true">$ </span>{activity.command}</code>
      {activity.cwd && <small>cwd: {activity.cwd}</small>}
      {activity.output && <pre>{activity.output}</pre>}
      {activity.error && <pre className="output-error">{activity.error}</pre>}
      {typeof activity.exitCode === "number" && <span className="exit-code">exit {activity.exitCode}</span>}
    </div>}
  </section>;
}

function DiffCard({ activity }: { activity: Activity }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const patch = activity.patch ?? "";
  const copyPatch = async () => {
    await navigator.clipboard.writeText(patch);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };
  return <section className="elements-tool-card elements-diff-card">
    <div className="elements-diff-card__toolbar">
      <button type="button" className="elements-tool-card__summary" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="card-icon"><FileDiff size={14} aria-hidden="true" /></span>
        <span className="elements-tool-card__copy"><strong>Edited file</strong><small>{activity.path}</small></span>
        <span className="card-status card-status--complete">{activity.status}</span>
        <ChevronRight size={14} className={open ? "chevron chevron--open" : "chevron"} aria-hidden="true" />
      </button>
      {open && <button type="button" className="icon-button" onClick={copyPatch} title="Copy diff" aria-label="Copy diff">{copied ? <Check size={13} /> : <Copy size={13} />}</button>}
    </div>
    {open && <div className="pierre-diff-shell">
      <PatchDiff
        patch={patch}
        disableWorkerPool
        options={{ diffStyle: "unified", disableFileHeader: true, theme: { dark: "github-dark", light: "github-light" } }}
      />
    </div>}
  </section>;
}

function GenericToolCard({ activity }: { activity: Activity }) {
  const [open, setOpen] = useState(false);
  return <section className="elements-tool-card">
    <button type="button" className="elements-tool-card__summary" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <span className="card-icon"><Info size={14} aria-hidden="true" /></span>
      <span className="elements-tool-card__copy"><strong>{activity.name ?? "Tool"}</strong><small>{activity.input}</small></span>
      <span className="card-status card-status--complete">{activity.status}</span>
      <ChevronRight size={14} className={open ? "chevron chevron--open" : "chevron"} aria-hidden="true" />
    </button>
    {open && <div className="elements-tool-card__details"><pre>{activity.output ?? activity.input}</pre></div>}
  </section>;
}

function ActivityList({ activities }: { activities: Activity[] }) {
  if (!activities.length) return null;
  return <div className="elements-activities" aria-label="Agent activity">
    {activities.map((activity, index) => activity.kind === "diff"
      ? <DiffCard key={activity.id ?? index} activity={activity} />
      : activity.kind === "command"
        ? <CommandCard key={activity.id ?? index} activity={activity} />
        : <GenericToolCard key={activity.id ?? index} activity={activity} />)}
  </div>;
}

function UserMessage() {
  return <MessagePrimitive.Root className="elements-user-message">
    <MessagePrimitive.Parts components={{ Text: ({ text }) => <p>{text}</p> }} />
  </MessagePrimitive.Root>;
}

function AssistantMessage({ dcc }: { dcc: any }) {
  const running = useAuiState((state) => state.message.status?.type === "running");
  const metadata = useAuiState((state) => state.message.metadata.custom);
  const activities = useMemo(() => activityOf({ custom: metadata }), [metadata]);
  return <MessagePrimitive.Root className="elements-assistant-message">
    <div className="message-author"><span className="agent-glyph" aria-hidden="true">A</span><strong>Personal Agent</strong>{running && <span className="stream-state">streaming</span>}</div>
    <div className="elements-message-copy">
      <MessagePrimitive.Parts components={{ Text: ({ text }) => <p>{text}{running && <span className="stream-caret" aria-hidden="true" />}</p> }} />
    </div>
    <ActivityList activities={activities} />
    {dcc && <DccCard presentation={dcc} />}
    <ActionBarPrimitive.Root hideWhenRunning className="message-actions">
      <ActionBarPrimitive.Copy asChild><button type="button" className="text-button">Copy reply</button></ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  </MessagePrimitive.Root>;
}

function Composer({ active, onCancel }: { active: boolean; onCancel: () => Promise<void> }) {
  return <div className="elements-composer-wrap">
    <ComposerPrimitive.Root className="elements-composer">
      <ComposerPrimitive.Input
        aria-label="Read-only comparison message"
        placeholder="Read-only comparison fixture"
        disabled
        minRows={1}
        maxRows={4}
      />
      <div className="elements-composer__footer">
        <span>Host-projected fixture</span>
        {active
          ? <ComposerPrimitive.Cancel className="send-button" aria-label="Cancel fixture playback"><X size={14} /></ComposerPrimitive.Cancel>
          : <button type="button" className="send-button" disabled aria-label="Read-only">↑</button>}
      </div>
    </ComposerPrimitive.Root>
  </div>;
}

function ElementsThread({ state, onCancel }: any) {
  const active = state.phase === "running" || state.phase === "waiting-approval";
  const items = useMemo<ThreadMessageLike[]>(() => {
    const result: ThreadMessageLike[] = state.messages.flatMap((message: any) =>
      message.role === "user" || message.role === "assistant"
        ? [{ id: message.id, role: message.role, content: message.content, createdAt: new Date(message.createdAt), metadata: { custom: { activities: message.activities ?? [] } } }]
        : [],
    );
    if (active && state.pending) {
      result.push(
        { id: `${state.pending.key}-user`, role: "user", content: state.pending.input, metadata: { custom: {} } },
        { id: `${state.pending.key}-assistant`, role: "assistant", content: state.pending.text, status: { type: "running" }, metadata: { custom: { activities: state.pending.activities } } },
      );
    }
    return result;
  }, [active, state.messages, state.pending]);

  const runtime = useExternalStoreRuntime({
    messages: items,
    convertMessage: (message) => message,
    isRunning: active,
    onNew: async (message: AppendMessage) => {
      if (message.content.some((part) => part.type === "text" && part.text.trim())) throw new MessageNotSentError();
    },
    onCancel: async () => onCancel(),
  });

  const components = useMemo(() => ({
    UserMessage,
    AssistantMessage: () => <AssistantMessage dcc={state.dcc} />,
  }), [state.dcc]);

  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root className="elements-thread">
      <ThreadPrimitive.Viewport className="elements-viewport" aria-label="Conversation history" autoScroll>
        <div className="elements-messages">
          <ThreadPrimitive.Messages components={components} />
          <p className="fixture-disclaimer" role="note">Playback is deterministic and read-only. Approval is projected by the comparison host.</p>
        </div>
      </ThreadPrimitive.Viewport>
      <Composer active={active} onCancel={async () => onCancel()} />
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}

function ActivityRail({ state }: any) {
  const metrics = state.pending?.activities ?? state.messages.flatMap((message: any) => message.activities ?? []);
  return <aside className="elements-rail">
    <div className="rail-heading"><span className="eyebrow">Current context</span><strong>Scene edit review</strong><small>{state.runId}</small></div>
    <div className="rail-section"><span>Primary agent</span><p>{state.agent?.name}</p></div>
    <div className="rail-section"><span>Subagent</span><p>Scene inspector <i className="dot dot--ok" /></p></div>
    <div className="rail-section"><span>Projected events</span><p>{state.eventCount} / 12</p></div>
    <div className="rail-section"><span>Activity</span><p>{metrics.length} cards · approval {state.approval?.status ?? "none"}</p></div>
    {state.dcc && <DccCard presentation={state.dcc} />}
  </aside>;
}

export default function ElementsView({ state, onCancel, narrow }: any) {
  return <div className="mode-surface elements-host">
    <div className="mode-caption"><strong>B · Composed slice</strong><span>Real assistant-ui runtime/primitives, a source-adapted 21st.dev command card, the real Pierre `PatchDiff`, and host-owned approval/cancel controls.</span></div>
    <Group key={narrow ? "narrow" : "wide"} className="elements-panels" orientation="horizontal" disabled={narrow}>
      <Panel id="elements-chat" minSize={280}><ElementsThread state={state} onCancel={onCancel} /></Panel>
      {!narrow && <>
        <Separator className="elements-separator" aria-label="Resize activity pane" />
        <Panel id="elements-rail" defaultSize="31%" minSize={180} maxSize="42%"><ActivityRail state={state} /></Panel>
      </>}
    </Group>
    {narrow && <ActivityRail state={state} />}
  </div>;
}
