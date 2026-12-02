const EVENT_TYPES = new Set([
  "session.started",
  "message.user",
  "assistant.text.delta",
  "assistant.text.final",
  "tool.started",
  "tool.completed",
  "diff.preview",
  "dcc.result",
  "approval.required",
  "approval.resolved",
  "run.completed",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateFixture(value) {
  if (!isRecord(value) || value.schema !== "dcc-mcp.agent-ui-comparison.events/v1") {
    throw new Error("Unsupported comparison fixture schema");
  }
  if (!isRecord(value.fixture) || value.fixture.kind !== "deterministic-test-fixture") {
    throw new Error("Comparison fixture must declare deterministic-test-fixture provenance");
  }
  if (!Array.isArray(value.events) || value.events.length === 0) {
    throw new Error("Comparison fixture must contain events");
  }

  let previousTime = -1;
  for (const [index, event] of value.events.entries()) {
    if (!isRecord(event) || event.seq !== index + 1) {
      throw new Error(`Event ${index + 1} has a non-contiguous sequence number`);
    }
    if (!EVENT_TYPES.has(event.type)) {
      throw new Error(`Event ${event.seq} has unsupported type ${String(event.type)}`);
    }
    if (typeof event.atMs !== "number" || !Number.isFinite(event.atMs) || event.atMs < previousTime) {
      throw new Error(`Event ${event.seq} has a non-monotonic timestamp`);
    }
    previousTime = event.atMs;
  }

  const terminal = value.events.at(-1);
  if (terminal?.type !== "run.completed") {
    throw new Error("Comparison fixture must end with run.completed");
  }
  return value;
}

export function createReplayState(fixture) {
  return {
    fixtureId: fixture.fixture.id,
    sessionId: fixture.fixture.sessionId,
    runId: fixture.fixture.runId,
    agent: fixture.fixture.agent,
    phase: "idle",
    lastEventType: null,
    eventCount: 0,
    messages: [],
    pending: null,
    approval: null,
    dcc: null,
  };
}

function ensurePending(state) {
  if (state.pending) return state.pending;
  return {
    key: `${state.runId}-turn-1`,
    input: "",
    text: "",
    source: state.agent?.name,
    createdAt: "2026-12-01T10:00:00.000Z",
    activities: [],
  };
}

function updateActivity(activities, id, update) {
  return activities.map((activity) => activity.id === id ? { ...activity, ...update } : activity);
}

function materializePending(state, phase, textOverride = undefined) {
  if (!state.pending) return { ...state, phase };
  const pending = state.pending;
  const activities = pending.activities.map((activity) =>
    activity.status === "running" || activity.status === "pending"
      ? { ...activity, status: "cancelled", endedAt: "2026-12-01T10:00:04.000Z" }
      : activity,
  );
  const createdAt = pending.createdAt ?? "2026-12-01T10:00:00.000Z";
  const assistantText = textOverride ?? pending.text ?? "";
  return {
    ...state,
    phase,
    pending: null,
    messages: [
      ...state.messages,
      {
        id: `${pending.key}-user`,
        role: "user",
        content: pending.input,
        source: pending.source,
        createdAt,
      },
      {
        id: `${pending.key}-assistant`,
        role: "assistant",
        content: assistantText,
        source: state.agent?.name,
        createdAt: "2026-12-01T10:00:03.000Z",
        activities,
      },
    ],
  };
}

export function applyEvent(state, event) {
  const next = {
    ...state,
    lastEventType: event.type,
    eventCount: state.eventCount + 1,
  };

  switch (event.type) {
    case "session.started":
      return {
        ...next,
        phase: "running",
        sessionId: event.sessionId,
        runId: event.runId,
        agent: { id: event.agentId, name: event.agentName },
      };
    case "message.user": {
      const pending = ensurePending(next);
      return {
        ...next,
        phase: "running",
        pending: { ...pending, input: event.content },
      };
    }
    case "assistant.text.delta": {
      const pending = ensurePending(next);
      return {
        ...next,
        phase: "running",
        pending: { ...pending, text: `${pending.text}${event.delta}` },
      };
    }
    case "assistant.text.final": {
      const pending = ensurePending(next);
      return {
        ...next,
        pending: { ...pending, text: event.content },
      };
    }
    case "tool.started": {
      const pending = ensurePending(next);
      return {
        ...next,
        pending: { ...pending, activities: [...pending.activities, event.activity] },
      };
    }
    case "tool.completed": {
      const pending = ensurePending(next);
      return {
        ...next,
        pending: {
          ...pending,
          activities: updateActivity(pending.activities, event.activityId, {
            status: event.status,
            output: event.output,
            exitCode: event.exitCode,
            endedAt: event.endedAt,
          }),
        },
      };
    }
    case "diff.preview": {
      const pending = ensurePending(next);
      return {
        ...next,
        pending: { ...pending, activities: [...pending.activities, event.activity] },
      };
    }
    case "dcc.result": {
      const pending = ensurePending(next);
      return {
        ...next,
        dcc: event.presentation,
        pending: { ...pending, activities: [...pending.activities, event.activity] },
      };
    }
    case "approval.required":
      return {
        ...next,
        phase: "waiting-approval",
        approval: { ...event.approval, status: "pending" },
      };
    case "approval.resolved":
      return {
        ...next,
        phase: "running",
        approval: next.approval?.id === event.approvalId
          ? { ...next.approval, status: event.decision }
          : next.approval,
      };
    case "run.completed":
      return materializePending(next, "completed");
    default:
      return next;
  }
}

export function projectEvents(fixture, events = fixture.events) {
  return events.reduce(applyEvent, createReplayState(fixture));
}

export function cancelReplay(state) {
  if (state.phase === "completed" || state.phase === "cancelled" || state.phase === "idle") {
    return state;
  }
  const cancelled = materializePending(state, "cancelled", state.pending?.text || "Run cancelled by the comparison host.");
  return {
    ...cancelled,
    approval: cancelled.approval ? { ...cancelled.approval, status: "cancelled" } : null,
  };
}

export function summarizeState(state) {
  const activities = [
    ...state.messages.flatMap((message) => message.activities ?? []),
    ...(state.pending?.activities ?? []),
  ];
  return {
    phase: state.phase,
    events: state.eventCount,
    messages: state.messages.length + (state.pending ? 2 : 0),
    commands: activities.filter((activity) => activity.kind === "command").length,
    diffs: activities.filter((activity) => activity.kind === "diff").length,
    tools: activities.filter((activity) => activity.kind === "tool").length,
    hasDccCard: Boolean(state.dcc),
    approval: state.approval?.status ?? "none",
  };
}
