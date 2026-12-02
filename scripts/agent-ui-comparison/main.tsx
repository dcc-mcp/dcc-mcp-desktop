import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import fixtureJson from "./events.json";
import { applyEvent, cancelReplay, createReplayState, projectEvents, summarizeState, validateFixture } from "./model.mjs";
import "./styles.css";

const AuroraView = lazy(() => import("./AuroraView"));
const ElementsView = lazy(() => import("./ElementsView"));
const DeepSeekProbe = lazy(() => import("./DeepSeekProbe"));

const fixture = validateFixture(fixtureJson);
const modes = [
  { id: "aurora", label: "AuroraView", detail: "Native shared component" },
  { id: "elements", label: "Agent Elements + Pierre", detail: "Composed slice" },
  { id: "deepseek", label: "DeepSeek Harness", detail: "Contract probe" },
] as const;

type ModeId = typeof modes[number]["id"];

function useReplay() {
  const finalState = useMemo(() => projectEvents(fixture), []);
  const [state, setState] = useState<any>(finalState);
  const [cursor, setCursor] = useState(fixture.events.length);
  const [playing, setPlaying] = useState(false);
  const [waitingForApproval, setWaitingForApproval] = useState(false);

  useEffect(() => {
    if (!playing || cursor >= fixture.events.length) return;
    const event = fixture.events[cursor];
    const delay = cursor === 0 ? 40 : 170;
    const timer = window.setTimeout(() => {
      setState((current: any) => applyEvent(current, event));
      setCursor((current) => current + 1);
      if (event.type === "approval.required") {
        setWaitingForApproval(true);
        setPlaying(false);
      } else if (event.type === "run.completed") {
        setPlaying(false);
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [cursor, playing]);

  const replay = () => {
    setState(createReplayState(fixture));
    setCursor(0);
    setWaitingForApproval(false);
    setPlaying(true);
  };

  const approve = () => {
    setWaitingForApproval(false);
    setPlaying(true);
  };

  const cancel = () => {
    setPlaying(false);
    setWaitingForApproval(false);
    setState((current: any) => cancelReplay(current));
  };

  const showFinal = () => {
    setState(finalState);
    setCursor(fixture.events.length);
    setPlaying(false);
    setWaitingForApproval(false);
  };

  return { state, replay, approve, cancel, showFinal, playing, waitingForApproval };
}

function StatusPill({ state }: { state: any }) {
  const label = state.phase === "waiting-approval"
    ? "Waiting for authorization"
    : state.phase === "completed"
      ? "Fixture complete"
      : state.phase === "cancelled"
        ? "Cancelled by host"
        : state.phase === "running"
          ? "Streaming fixture"
          : "Ready";
  return <span className={`status-pill status-pill--${state.phase}`}><i aria-hidden="true" />{label}</span>;
}

function App() {
  const [mode, setMode] = useState<ModeId>(() => {
    const requested = new URLSearchParams(window.location.search).get("mode");
    return modes.find((item) => item.id === requested)?.id ?? "aurora";
  });
  const [narrow, setNarrow] = useState(false);
  const replay = useReplay();
  const summary = summarizeState(replay.state);
  const active = replay.state.phase === "running" || replay.state.phase === "waiting-approval";

  const ModeView = mode === "aurora" ? AuroraView : mode === "elements" ? ElementsView : DeepSeekProbe;

  return <div className="comparison-shell">
    <header className="comparison-header">
      <div className="comparison-title">
        <span className="eyebrow">DCC-MCP Desktop</span>
        <h1>Agent UI comparison harness</h1>
        <p>One deterministic event sequence. No live process or credential is accessed.</p>
      </div>
      <div className="fixture-identity" aria-label="Fixture identity">
        <span>{fixture.fixture.id}</span>
        <code>{fixture.fixture.sessionId}</code>
        <code>{fixture.fixture.runId}</code>
      </div>
    </header>

    <nav className="mode-tabs" aria-label="Comparison surface">
      {modes.map((item) => <button
        key={item.id}
        type="button"
        aria-selected={mode === item.id}
        className={mode === item.id ? "mode-tab mode-tab--active" : "mode-tab"}
        onClick={() => setMode(item.id)}
      >
        <span>{item.label}</span>
        <small>{item.detail}</small>
      </button>)}
    </nav>

    <section className="control-strip" aria-label="Fixture playback controls">
      <StatusPill state={replay.state} />
      <span className="fixture-note">Synthetic fixture · same {fixture.events.length} events · {summary.commands} command · {summary.diffs} diff · {summary.tools} DCC/tool card</span>
      <div className="control-actions">
        <button type="button" className="button button--primary" onClick={replay.replay}>Replay stream</button>
        {replay.waitingForApproval && <button type="button" className="button" onClick={replay.approve}>Approve</button>}
        <button type="button" className="button" onClick={replay.cancel} disabled={!active}>Cancel</button>
        <button type="button" className="button button--quiet" onClick={replay.showFinal}>Load final</button>
        <label className="toggle"><input type="checkbox" checked={narrow} onChange={(event) => setNarrow(event.target.checked)} />Narrow dock</label>
      </div>
    </section>

    {replay.waitingForApproval && <section className="approval-strip" role="alert">
      <div><span className="eyebrow">Host approval projection</span><strong>{replay.state.approval?.title}</strong><p>{replay.state.approval?.summary}</p></div>
      <div className="approval-actions">
        <button type="button" className="button" onClick={replay.cancel}>Reject and cancel</button>
        <button type="button" className="button button--primary" onClick={replay.approve}>Approve and continue</button>
      </div>
    </section>}

    <main className={narrow ? "comparison-stage comparison-stage--narrow" : "comparison-stage"} data-mode={mode}>
      <Suspense fallback={<div className="loading-card" role="status">Loading comparison slice…</div>}>
        <ModeView state={replay.state} onCancel={() => replay.cancel()} narrow={narrow} />
      </Suspense>
    </main>

    <footer className="comparison-footer">
      <span>Playback controls exercise the shared projection only; they do not call ACP, CueMesh, a DCC, or a model.</span>
      <span>Inspected 2026-12-01 · no package or lockfile changes</span>
    </footer>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App />);
