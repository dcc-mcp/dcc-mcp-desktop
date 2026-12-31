import { useEffect, useMemo, useRef, useState } from 'react';
import { LayersIcon } from '@auroraview/icons/ui';
import { ChevronDown } from 'lucide-react';
import { useOverlayOcclusion } from '../../../lib/useOverlayOcclusion';
import type { Connection, DccInstance } from './client';
import {
  listDccSkills, liveSkillTargets, sameTarget,
  type BackendSkill, type DccChoice, type SkillTarget,
} from './dccTurnSkills';
import './TurnSkillPicker.css';

interface Props {
  connection: Connection;
  instances: readonly DccInstance[];
  current?: string;
  choice?: DccChoice;
  disabled: boolean;
  onChoose: (choice?: DccChoice) => void;
}

const labels: Record<string, string> = {
  maya: 'Maya', blender: 'Blender', houdini: 'Houdini', '3dsmax': '3ds Max', unreal: 'Unreal Editor',
};

function targetText(target: SkillTarget) {
  return labels[target.app] + ' · PID ' + target.host_pid + ' · ' + target.id.slice(0, 8);
}

export function DccSkillPicker({ connection, instances, current, choice, disabled, onChoose }: Props) {
  const picker = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [filter, setFilter] = useState('');
  const [catalog, setCatalog] = useState<{
    connection: Connection; target: SkillTarget; rows?: BackendSkill[]; failed?: boolean;
  }>();
  const targets = useMemo(() => liveSkillTargets(instances), [instances]);
  useOverlayOcclusion(open && (targets.length > 0 || !!choice));
  const groups = [...new Set(targets.map(item => item.app))].sort();
  const target = targets.find(item => item.id === (preview ?? current));
  const rows = open && target && catalog?.connection === connection && sameTarget(catalog.target, target)
    ? catalog : undefined;
  const stale = !!choice && (current !== choice.target.id || !targets.some(item => sameTarget(item, choice.target)));

  useEffect(() => {
    if (!open || !target) {
      setCatalog(undefined);
      return;
    }
    let live = true;
    setCatalog(undefined);
    void listDccSkills(connection, target).then(
      items => { if (live) setCatalog({ connection, target, rows: items }); },
      () => { if (live) setCatalog({ connection, target, failed: true }); },
    );
    return () => { live = false; };
  }, [connection, open, target?.app, target?.id, target?.host_pid, target?.gateway_id]);

  function choose(selection?: DccChoice) {
    if (disabled) return;
    onChoose(selection);
    if (picker.current) picker.current.open = false;
  }

  if (!targets.length && !choice) return null;
  const matches = rows?.rows?.filter(skill => skill.name.toLowerCase().includes(filter.trim().toLowerCase()));
  return <details ref={picker} className="cm-turn-skill-picker cm-dcc-skill-picker"
    onToggle={event => {
      if (event.currentTarget !== event.target) return;
      setOpen(event.currentTarget.open);
      setPreview(undefined);
      setFilter('');
    }}>
    <summary aria-label="选择本轮 DCC 技能">
      <LayersIcon decorative size={14} />
      <span className="cm-turn-skill-trigger-label">DCC 技能</span>
      <span className="cm-turn-skill-summary" aria-live="polite">{stale ? '目标已变化' : choice?.name ?? '自动'}</span>
      <ChevronDown className="cm-turn-skill-chevron" size={13} aria-hidden="true" />
    </summary>
    <div className="cm-turn-skill-panel">
      <p className="cm-turn-skill-description">浏览目录不会加载技能。选择后仅在发送时加载，不会授予修改权限。</p>
      <div className="cm-turn-skill-modes">
        <button type="button" aria-pressed={!choice} disabled={disabled} onClick={() => choose()}>自动选择</button>
      </div>
      {stale && <p className="cm-turn-skill-warning" role="alert">请重新选择实例，或清除本轮技能。</p>}
      <select aria-label="浏览在线 DCC 实例" value={target?.id ?? ''} disabled={disabled}
        onChange={event => { setPreview(event.currentTarget.value); setFilter(''); }}>
        <option value="">选择在线实例</option>
        {groups.map(app => <optgroup key={app} label={labels[app]}>
          {targets.filter(item => item.app === app).map(item =>
            <option key={item.id} value={item.id}>{targetText(item)}</option>)}
        </optgroup>)}
      </select>
      {target && <>
        <input type="search" aria-label="搜索 DCC 技能" placeholder="搜索 DCC 技能" value={filter}
          onChange={event => setFilter(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); event.stopPropagation(); }} />
        {target.id !== current && <p className="cm-turn-skill-hint">选中技能后，本轮将绑定到上方实例。</p>}
        {!rows && <p role="status">正在读取技能目录…</p>}
        {rows?.failed && <p className="cm-turn-skill-warning" role="status">无法确认目录，请检查连接后重新打开。</p>}
        {matches && !matches.length && <p role="status">没有匹配的技能</p>}
        {matches && <ul className="cm-turn-skill-options" aria-label="当前实例技能">
          {matches.map(skill => {
            const selected = !!choice && sameTarget(choice.target, target) && choice.name === skill.name;
            return <li key={skill.name}>
              <label data-checked={selected || undefined} data-disabled={disabled || !skill.available || undefined}>
                <input type="radio" name="dcc-turn-skill" checked={selected} disabled={disabled || !skill.available}
                  onChange={() => choose({ target, name: skill.name })} />
                <span className="cm-turn-skill-option-copy">
                  <span>{skill.name}</span>
                  <small>{!skill.available ? '依赖或权限未确认' : skill.loaded ? '已加载' : '已安装，按需加载'}</small>
                </span>
              </label>
            </li>;
          })}
        </ul>}
      </>}
    </div>
  </details>;
}
