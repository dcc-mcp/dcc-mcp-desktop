import { ChevronDown, ShieldCheck, Sparkles } from 'lucide-react';
import { useId, useMemo } from 'react';
import './TurnSkillPicker.css';

export const MAX_TURN_SKILLS = 16;

export type TurnSkillSelection = readonly string[] | undefined;

export interface TurnSkillPickerProps {
  allowedSkillIds: readonly string[];
  skillLabels?: Readonly<Record<string, string | null | undefined>>;
  selection: TurnSkillSelection;
  disabled?: boolean;
  onChange: (selection: string[] | undefined) => void;
}

function uniqueSkillIds(ids: readonly string[]) {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const candidate of ids) {
    if (typeof candidate !== 'string') continue;
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    unique.push(candidate);
  }
  return unique;
}

/**
 * Converts a run selection to the CueMesh contract without changing its mode:
 * undefined inherits Agent defaults, while [] explicitly disables guidance.
 */
export function normalizeTurnSkillSelection(
  selection: TurnSkillSelection,
  allowedSkillIds: readonly string[],
): string[] | undefined {
  if (selection === undefined) return undefined;

  const allowed = new Set(uniqueSkillIds(allowedSkillIds));
  const selected: string[] = [];
  const seen = new Set<string>();
  for (const candidate of selection) {
    if (typeof candidate !== 'string') continue;
    if (!candidate || seen.has(candidate) || !allowed.has(candidate)) continue;
    seen.add(candidate);
    selected.push(candidate);
    if (selected.length === MAX_TURN_SKILLS) break;
  }
  return selected;
}

function rejectedSkillCount(selection: TurnSkillSelection, allowedSkillIds: readonly string[]) {
  if (!selection) return 0;
  const allowed = new Set(uniqueSkillIds(allowedSkillIds));
  const accepted = new Set<string>();
  let rejected = 0;
  for (const candidate of selection) {
    if (typeof candidate !== 'string') {
      rejected += 1;
      continue;
    }
    if (!candidate) continue;
    if (!allowed.has(candidate)) {
      rejected += 1;
      continue;
    }
    if (accepted.has(candidate)) continue;
    if (accepted.size === MAX_TURN_SKILLS) {
      rejected += 1;
      continue;
    }
    accepted.add(candidate);
  }
  return rejected;
}

function skillLabel(id: string, labels: TurnSkillPickerProps['skillLabels']) {
  const candidate = labels?.[id];
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : id;
}

export default function TurnSkillPicker({
  allowedSkillIds,
  skillLabels,
  selection,
  disabled = false,
  onChange,
}: TurnSkillPickerProps) {
  const descriptionId = useId();
  const allowedIds = useMemo(() => uniqueSkillIds(allowedSkillIds), [allowedSkillIds]);
  const normalizedSelection = normalizeTurnSkillSelection(selection, allowedIds);
  const selectedIds = normalizedSelection ?? [];
  const selected = new Set(selectedIds);
  const rejectedCount = rejectedSkillCount(selection, allowedIds);
  const unavailable = allowedIds.length === 0;
  const isDefault = selection === undefined;
  const isDisabled = selection !== undefined && selection.length === 0;
  const atLimit = selectedIds.length >= MAX_TURN_SKILLS;
  const mode = unavailable ? 'unavailable' : isDefault ? 'default' : isDisabled ? 'off' : 'explicit';
  const summary = unavailable
    ? '不可用'
    : isDefault
      ? 'Agent 默认'
      : isDisabled
        ? '本轮关闭'
        : `${selectedIds.length} 项${atLimit ? ' · 上限' : ''}`;

  function commit(nextSelection: TurnSkillSelection) {
    if (disabled) return;
    onChange(normalizeTurnSkillSelection(nextSelection, allowedIds));
  }

  function toggle(id: string) {
    if (disabled || unavailable) return;
    if (selected.has(id)) {
      commit(selectedIds.filter((candidate) => candidate !== id));
      return;
    }
    if (atLimit) return;
    commit([...selectedIds, id]);
  }

  return <details className="cm-turn-skill-picker" data-mode={mode} data-disabled={disabled || undefined}>
    <summary aria-label={`本轮 Skill 指导：${summary}`}>
      <Sparkles size={14} aria-hidden="true" />
      <span className="cm-turn-skill-trigger-label">Skills</span>
      <span className="cm-turn-skill-summary" aria-live="polite">{summary}</span>
      <ChevronDown className="cm-turn-skill-chevron" size={13} aria-hidden="true" />
    </summary>
    <div className="cm-turn-skill-panel">
      <p className="cm-turn-skill-description" id={descriptionId}>
        <ShieldCheck size={13} aria-hidden="true" />仅提供本轮的提示指导，不会授予工具或 DCC 权限。
      </p>

      {unavailable ? <p className="cm-turn-skill-unavailable" role="status">
        当前 Agent 没有返回可用于本轮的 Skill 指导。
      </p> : <>
        <div className="cm-turn-skill-modes" role="group" aria-label="本轮 Skill 指导模式">
          <button type="button" aria-pressed={isDefault} disabled={disabled} onClick={() => commit(undefined)}>
            Agent 默认
          </button>
          <button type="button" aria-pressed={isDisabled} disabled={disabled} onClick={() => commit([])}>
            不使用指导
          </button>
        </div>
        <p className="cm-turn-skill-hint">
          {isDefault
            ? '本轮沿用 Agent 的默认 Skill 指导。勾选任意项后会改为明确选择。'
            : isDisabled
              ? '本轮不发送 Skill 指导。勾选任意项后会改为明确选择。'
              : '本轮只发送勾选的 Skill 指导；不会合并 Agent 默认值。'}
        </p>

        {rejectedCount > 0 && <p className="cm-turn-skill-warning" role="status">
          已忽略 {rejectedCount} 个不可用或超出上限的 Skill ID。
        </p>}

        <ul className="cm-turn-skill-options" aria-label="可用 Skill 指导">
          {allowedIds.map((id) => {
            const checked = selected.has(id);
            const label = skillLabel(id, skillLabels);
            const optionDisabled = disabled || (!checked && atLimit);
            return <li key={id}>
              <label data-checked={checked || undefined} data-disabled={optionDisabled || undefined}>
                <input type="checkbox" checked={checked} disabled={optionDisabled}
                  aria-label={label === id ? id : `${label} (${id})`}
                  aria-describedby={descriptionId} onChange={() => toggle(id)} />
                <span className="cm-turn-skill-option-copy">
                  <span>{label}</span>
                  {label !== id && <small>{id}</small>}
                </span>
              </label>
            </li>;
          })}
        </ul>
        <p className="cm-turn-skill-limit" aria-live="polite">
          已选 {selectedIds.length} / {MAX_TURN_SKILLS}
          {atLimit ? '。如需调整，请先取消一项。' : ''}
        </p>
      </>}
    </div>
  </details>;
}
