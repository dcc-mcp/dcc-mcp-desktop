import { AgentPromptSuggestions } from '@auroraview/agent-ui/composer-pickers';
import { useStore } from 'zustand';
import { homeSkillSync, saveHomePreferences, useHomePreferences } from '../homePreferences.js';
import { useSkillLabels } from './labels.js';
import { phases, type Phase, type StageAction } from './rules.js';
import './stageSkills.css';

export function PhasePicker({ stages }: { stages?: ReadonlySet<Phase> }) {
  const label = useSkillLabels();
  const phase = useHomePreferences(state => state.skillPhase);
  const sync = useStore(homeSkillSync.state);
  return <select className="dcc-skill-select" data-skill-phase aria-label={label('phase')} value={phase}
    disabled={sync.status === 'loading' || sync.status === 'error'}
    onChange={event => saveHomePreferences({ skillPhase: event.currentTarget.value as Phase }, sync.owner ?? null)}>
    {phases.filter(id => !stages || stages.has(id) || id === phase || id === 'general')
      .map(id => <option key={id} value={id}>{label(id)}</option>)}
  </select>;
}

/** FocusShortcuts owns the fixed icon set. Agent UI renders the variable skill IDs. */
export function StageShortcuts({ pins, stages, showAll, onChoose }: {
  pins: readonly StageAction[];
  stages: ReadonlySet<Phase>;
  showAll: boolean;
  onChoose: (pin: StageAction | 'all') => void;
}) {
  const label = useSkillLabels();
  const shortcuts = pins.filter(pin => pin.group === 'shortcuts');
  const switchable = stages.size > 1 || (stages.size === 1 && (!stages.has('general') || !pins.length));
  if (!shortcuts.length && !switchable && !showAll) return null;
  return <div className="dcc-stage-shortcuts">
    {switchable && <PhasePicker stages={stages} />}
    <AgentPromptSuggestions variant="pills"
      suggestions={shortcuts.map(({ skillId, display }) => ({
        id: skillId, label: display?.name || '$' + skillId,
        description: display?.description || '$' + skillId, prompt: label('draft'),
      }))}
      onSelect={({ id }) => {
        const pin = shortcuts.find(item => item.skillId === id);
        if (pin) onChoose(pin);
      }} />
    {showAll && <button type="button" data-skill-all onClick={() => onChoose('all')}
      className="min-h-9 max-w-full shrink-0 truncate whitespace-nowrap rounded-lg px-2 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
      {label('all')}
    </button>}
  </div>;
}
