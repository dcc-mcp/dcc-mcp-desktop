import { useEffect, useRef, useState } from 'react';
import { read, type AgentResourceList, type AgentSkill, type Connection } from './client';
import { normalizeTurnSkillSelection, type TurnSkillSelection } from './TurnSkillPicker';

interface Scope {
  connection: Connection;
  agentId: string;
  sessionId: string;
  generation: number;
}

interface Catalog extends Scope {
  ids: string[];
  labels: Record<string, string>;
}

/** Load only guidance IDs explicitly advertised by the current CueMesh Agent. */
export function useTurnSkills(connection: Connection | null, agentId: string, sessionId: string, enabled: boolean) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [choice, setChoice] = useState<(Scope & { selection: TurnSkillSelection })>();
  const scope = useRef({ connection, agentId, sessionId, enabled, generation: 0 });
  if (scope.current.connection !== connection || scope.current.agentId !== agentId
    || scope.current.sessionId !== sessionId || scope.current.enabled !== enabled) {
    scope.current = { connection, agentId, sessionId, enabled, generation: scope.current.generation + 1 };
  }
  const generation = scope.current.generation;

  useEffect(() => {
    if (!connection || !agentId || !enabled) return;
    let active = true;
    void read<{ skills: AgentResourceList<AgentSkill>; prompt_guidance?: unknown }>(connection,
      { kind: 'agent_skills', id: agentId }).then((response) => {
      if (!active || !Array.isArray(response.prompt_guidance)) return;
      const ids = [...new Set(response.prompt_guidance.filter((id): id is string =>
        typeof id === 'string' && id.length > 0 && id === id.trim() && !/[\u0000-\u001f\u007f]/.test(id)))];
      const labels: Record<string, string> = {};
      for (const skill of response.skills?.items ?? []) {
        if (ids.includes(skill.id) && skill.name) labels[skill.id] = skill.name;
      }
      setCatalog({ connection, agentId, sessionId, generation, ids, labels });
    }).catch(() => { if (active) setCatalog(undefined); });
    return () => { active = false; };
  }, [connection, agentId, sessionId, enabled, generation]);

  const current = enabled && catalog?.generation === generation ? catalog : undefined;
  const selection = current && choice?.generation === generation
    ? normalizeTurnSkillSelection(choice?.selection, current.ids) : undefined;
  return {
    catalog: current,
    selection,
    select(next: string[] | undefined) {
      if (!connection || !current) return;
      setChoice({ connection, agentId, sessionId, generation, selection: normalizeTurnSkillSelection(next, current.ids) });
    },
  };
}
