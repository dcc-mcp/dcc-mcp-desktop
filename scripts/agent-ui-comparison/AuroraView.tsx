import { AgentThread, AgentWorkspace } from "@auroraview/agent-ui";
import "@auroraview/agent-ui/styles.css";
import { DccCard } from "./DccCard";

export default function AuroraView({ state, onCancel }: any) {
  const active = state.phase === "running" || state.phase === "waiting-approval";
  const pending = active ? state.pending : undefined;
  const activityRail = <aside className="rail-content">
    <div className="rail-heading"><span className="eyebrow">Run context</span><strong>{state.agent?.name}</strong><small>{state.runId}</small></div>
    <div className="rail-section"><span>Current task</span><p>{state.phase === "completed" ? "Inspected Blender scene and prepared a reversible route change." : "Inspecting the fixture scene."}</p></div>
    <div className="rail-section"><span>Subagent</span><p>Scene inspector <i className="dot dot--ok" aria-label="completed" /></p></div>
    {state.dcc && <DccCard presentation={state.dcc} />}
  </aside>;

  const history = <aside className="rail-content">
    <div className="rail-heading"><span className="eyebrow">Personal Agent</span><strong>Current session</strong><small>Fixture context only</small></div>
    <div className="history-item history-item--active"><span>Scene edit review</span><small>{state.phase}</small></div>
  </aside>;

  return <div className="mode-surface aurora-host">
    <div className="mode-caption"><strong>A · AuroraView native</strong><span>Actual `AgentWorkspace` and `AgentThread`; AuroraView renders its own tool, command, and unified diff cards.</span></div>
    <AgentWorkspace
      preset="dcc"
      className="aurora-workspace"
      labels={{ history: "Sessions", conversation: "Chat", preview: "Activity" }}
      history={history}
      preview={activityRail}
      previewVisible
    >
      <AgentThread
        messages={state.messages}
        pending={pending}
        enabled={false}
        onSend={async () => { throw new Error("Comparison fixture is read-only."); }}
        onCancel={active ? async () => onCancel() : undefined}
        assistantIdentity={<span>{state.agent?.name}</span>}
        renderAssistantExtension={() => state.dcc ? <DccCard presentation={state.dcc} /> : null}
        status={<p className="fixture-disclaimer" role="note">Read-only event projection. Host approval controls are outside the shared thread.</p>}
        labels={{
          placeholder: "Read-only comparison fixture",
          waiting: "Streaming from the shared fixture",
          stop: "Cancel fixture playback",
        }}
      />
    </AgentWorkspace>
  </div>;
}
