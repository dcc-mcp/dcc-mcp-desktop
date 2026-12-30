import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { DCC_ECOSYSTEM_CATALOG } from '../../../config/dccCatalog.js';
import { hostPolicy } from '../../../vendor/conversation/HostTheme.js';
import { saveHomePreferences, useHomePreferences, type HomeGroup } from '../homePreferences.js';
import { useSkillLabels } from './labels.js';
import { enabledAgent, hostKey, pinKey, pinLimit, skillStatus, type SkillPin } from './rules.js';
import { PhasePicker } from './StageShortcuts.js';
import { StagePreset } from './StagePreset.js';
import { useStageCatalog } from './workbench.js';

const products = new Map(DCC_ECOSYSTEM_CATALOG.map(item => [hostKey(item.id), item.name]));
const hostName = (host: string) => host === 'desktop' ? 'Desktop' : hostPolicy(host)?.name ?? products.get(host) ?? host;

export function SkillSettings() {
  const label = useSkillLabels();
  const [selectedAgent, setAgent] = useState<string>();
  const { scope, catalog, sync, ready } = useStageCatalog(true, selectedAgent);
  const preferences = useHomePreferences();
  const { skillPins: pins, skillPhase: phase } = preferences;
  const [skillId, setSkill] = useState('');
  const [query, setQuery] = useState('');
  const [selectedHost, setHost] = useState<string>();
  const agentId = selectedAgent ?? scope.agentId;
  const host = selectedHost ?? scope.host;
  const hosts = new Set(['desktop', scope.host, ...products.keys(), ...pins.map(pin => pin.host)]);
  const status = (id: string, agent: string, product: string) => {
    if (!catalog.has(id)) return 'missing';
    if (!scope.live || !ready) return 'disabled';
    return skillStatus(catalog.get(id), { ...scope, agentId: agent, host: product });
  };
  const searchable = catalog.size > 12;
  const search = searchable ? query.trim().replace(/^\$/, '').toLowerCase() : '';
  const options = [...catalog.values()]
    .filter(row => !search || [row.id, row.name, row.description].some(text =>
      typeof text === 'string' && text.toLowerCase().includes(search)))
    .map(item => ({
      id: item.id, title: 'guidanceFor' in item ? item.name + ' · $' + item.id : item.id,
      state: status(item.id, agentId, host),
    }));
  const full = pins.length >= pinLimit;
  const update = (skillPins: SkillPin[]) => saveHomePreferences({ skillPins }, sync.owner ?? null);

  function addButton(group: HomeGroup) {
    const pin = { skillId, agentId, host, phase, group };
    const disabled = full || !preferences[group].visible || status(skillId, agentId, host) !== 'available' ||
      pins.some(item => pinKey(item) === pinKey(pin));
    return <button type="button" data-skill-add={group} disabled={disabled}
      onClick={() => { if (!disabled) update([...pins, pin]); }}
      className="inline-flex min-h-9 min-w-0 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-[var(--dcc-inset)] px-2 enabled:hover:bg-[var(--dcc-hover)] disabled:opacity-50">
      <Plus size={14} aria-hidden className="shrink-0" /><span className="min-w-0 truncate">{label(group)}</span>
    </button>;
  }

  return <fieldset className="min-w-0 space-y-2 border-t border-[var(--dcc-divider)] pt-2">
    <legend className="pr-2 font-medium">{label('skills')}</legend>
    <p role="status" data-skill-sync={sync.status} className="text-xs leading-5 text-[var(--dcc-secondary)]">
      {label(!scope.live ? 'offline' : full && ready ? 'limit' : sync.status)}
    </p>
    {catalog.size > 0 ? <>
      {searchable && <input type="search" data-skill-search className="dcc-skill-select" value={query}
        aria-label={label('search')} placeholder={label('search')} autoComplete="off"
        onChange={event => { setQuery(event.currentTarget.value); setSkill(''); }} />}
      <select data-skill-choice className="dcc-skill-select" aria-label={label('choose')}
        value={catalog.has(skillId) ? skillId : ''} onChange={event => setSkill(event.currentTarget.value)}>
        <option value="">{label(options.length ? 'choose' : 'noMatch')}</option>
        {(['available', 'discovered', 'disabled'] as const).map(state => {
          const rows = options.filter(item => item.state === state);
          return rows.length > 0 && <optgroup key={state} label={label(state)}>
            {rows.map(({ id, title }) => <option key={id} value={id} disabled={state !== 'available'}>{title}</option>)}
          </optgroup>;
        })}
      </select>
    </> : <p className="text-xs text-[var(--dcc-secondary)]">{label('empty')}</p>}
      <div className="dcc-skill-fields">
        <label>{label('phase')}<PhasePicker /></label>
        <label>{label('agent')}
          <select className="dcc-skill-select" data-skill-agent value={agentId}
            onChange={event => {
              const previous = catalog.get(skillId);
              if (previous && 'guidanceFor' in previous) setSkill('');
              setAgent(event.currentTarget.value);
            }}>
            {!scope.agents.some(agent => agent.id === agentId) && <option value={agentId} disabled>{label('agent')}</option>}
            {scope.agents.map(agent => <option key={agent.id} value={agent.id} disabled={!enabledAgent(agent)}>
              {agent.name || agent.id}
            </option>)}
          </select>
        </label>
        <label>{label('host')}
          <select className="dcc-skill-select" data-skill-host value={host}
            onChange={event => setHost(event.currentTarget.value)}>
            {!host && <option value="" disabled>{label('host')}</option>}
            {[...hosts].filter(Boolean).map(id => <option key={id} value={id}>{hostName(id)}</option>)}
          </select>
        </label>
      </div>
    {catalog.size > 0 && <div className="grid grid-cols-2 gap-2">{addButton('shortcuts')}{addButton('gallery')}</div>}
    {pins.map(pin => {
      const agent = scope.agents.find(item => item.id === pin.agentId);
      const detail = [label(pin.group), label(pin.phase), agent?.name || pin.agentId, hostName(pin.host)].join(' · ');
      const state = status(pin.skillId, pin.agentId, pin.host);
      const remove = [label('remove'), '$' + pin.skillId, detail].join(' ');
      return <div key={pinKey(pin)} className="flex min-w-0 items-center gap-2" data-skill-pin={pinKey(pin)}>
        <span className="min-w-0 flex-1">
          <span className="block truncate" title={pin.skillId}>${pin.skillId}</span>
          <span className="block break-words text-xs leading-5 text-[var(--dcc-secondary)]">
            {detail} · {label(state)}
          </span>
        </span>
        <button type="button" aria-label={remove} title={remove} data-skill-remove={pinKey(pin)} disabled={!ready}
          onClick={() => update(pins.filter(item => pinKey(item) !== pinKey(pin)))}
          className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-[var(--dcc-hover)]">
          <X size={16} aria-hidden />
        </button>
      </div>;
    })}
    <StagePreset pins={pins} agentId={agentId} host={host} phase={phase} syncOwner={sync.owner ?? null}
      disabled={!scope.live || !ready || !scope.agents.some(a => a.id === agentId && enabledAgent(a))}
      status={id => status(id, agentId, host)} />
  </fieldset>;
}
