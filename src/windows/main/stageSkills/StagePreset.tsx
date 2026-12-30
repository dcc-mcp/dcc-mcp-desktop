import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, FileUp } from 'lucide-react';
import { homeSkillSync, saveHomePreferences, useHomePreferences } from '../homePreferences.js';
import { useSkillLabels } from './labels.js';
import { exportPreset, parsePreset, planPreset, presetBytes, type Destination } from './preset.js';
import { pinKey, type SkillPin, type SkillStatus } from './rules.js';
import type { SkillOwner } from './sync.js';

type Props = Destination & {
  pins: readonly SkillPin[];
  disabled: boolean;
  syncOwner: SkillOwner | null;
  status: (skill: string) => SkillStatus | 'missing';
};

const copy = {
  title: ['共享本环节的技能', 'Share stage shortcuts'],
  help: ['只分享技能编号和展示位置。接收方自行选择助理，导入不会安装或运行技能。',
    'Share IDs and placements only. Choose a local agent. Importing never installs or runs a skill.'],
  copy: ['复制方案', 'Copy preset'],
  paste: ['粘贴团队方案，或选择 JSON 文件', 'Paste a preset or choose a JSON file'],
  file: ['选择方案文件', 'Open preset'],
  copied: ['已复制，可发给同事', 'Copied for sharing'],
  manual: ['已选中方案，请手动复制', 'Selected. Copy the text manually.'],
  invalid: ['方案无法识别，或文件超过 16 KB', 'Invalid preset or file larger than 16 KB'],
  context: ['请在上方选择相同的软件和制作环节', 'Select the matching host and production stage above'],
  existing: ['已添加', 'Already added'],
  waiting: ['待当前环境确认', 'Pending verification'],
  skip: ['已禁用，跳过', 'Disabled, skipped'],
  apply: ['添加至所选助理', 'Add to selected agent'],
  clear: ['清空预览', 'Clear preview'],
  preview: ['方案预览', 'Preview'],
} as const;
const button = 'inline-flex min-h-9 min-w-0 items-center justify-center gap-1 rounded-lg bg-[var(--dcc-inset)] px-2 text-xs enabled:hover:bg-[var(--dcc-hover)] disabled:opacity-50';

export function StagePreset({ pins, agentId, host, phase, syncOwner, disabled, status }: Props) {
  const { t, i18n } = useTranslation();
  const zh = (i18n?.resolvedLanguage || i18n?.language || '').startsWith('zh');
  const msg = (key: keyof typeof copy) => t('stageSkills.preset.' + key, { defaultValue: copy[key][zh ? 0 : 1] });
  const label = useSkillLabels();
  const [text, setText] = useState('');
  const [note, setNote] = useState<keyof typeof copy>();
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const operation = useRef(0);
  // A file picker temporarily blurs the panel. Keep the preview through a
  // same-account focus refresh, and clear it on an actual account change.
  const ownerKey = syncOwner?.account;
  const lastAccount = useRef(ownerKey);
  useEffect(() => {
    if (!ownerKey || lastAccount.current === ownerKey) return;
    lastAccount.current = ownerKey;
    operation.current++;
    setText('');
    setNote(undefined);
  }, [ownerKey]);
  useEffect(() => {
    setText('');
    setNote(undefined);
    return () => { operation.current++; };
  }, [agentId]);
  const target = { agentId, host, phase };
  const sharing = exportPreset(pins, target);
  const preset = parsePreset(text);
  const plan = preset && planPreset(preset, target, pins, status);
  const change = (value: string) => {
    operation.current++;
    setNote(undefined);
    setText(value);
  };
  async function share() {
    if (!sharing || disabled) return;
    const ticket = ++operation.current;
    const data = JSON.stringify(sharing, null, 2);
    try {
      await navigator.clipboard.writeText(data);
      if (ticket === operation.current) setNote('copied');
    } catch {
      if (ticket !== operation.current) return;
      setText(data);
      setNote('manual');
      requestAnimationFrame(() => { if (operation.current === ticket) area.current?.select(); });
    }
  }
  async function open(item?: File) {
    if (!item || disabled) return;
    const ticket = ++operation.current;
    setText('');
    setNote(undefined);
    const content = item.size <= presetBytes ? await item.text().catch(() => '') : '';
    if (ticket !== operation.current) return;
    if (!parsePreset(content)) setNote('invalid');
    else setText(content);
  }
  function apply() {
    if (disabled || !preset || plan?.kind !== 'preview' || !plan.additions.length || plan.exceedsLimit) return;
    const current = useHomePreferences.getState();
    if (current.skillPins !== pins || current.skillPhase !== phase ||
        (homeSkillSync.state.getState().owner ?? null) !== syncOwner) return;
    const confirmed = planPreset(preset, target, current.skillPins, status);
    if (confirmed.kind !== 'preview' || confirmed.exceedsLimit ||
        confirmed.additions.map(pinKey).join(',') !== plan.additions.map(pinKey).join(',')) return;
    saveHomePreferences({ skillPins: [...pins, ...confirmed.additions] }, syncOwner);
    change('');
  }
  return <details className="min-w-0 text-xs" data-skill-preset>
    <summary className="cursor-pointer py-2 font-medium">{msg('title')}</summary>
    <p className="leading-5 text-[var(--dcc-secondary)]">{msg('help')}</p>
    <div className="my-2 flex flex-wrap gap-2">
      <button type="button" className={button} disabled={disabled || !sharing} onClick={() => void share()}>
        <Copy size={14} aria-hidden />{msg('copy')}
      </button>
      <input ref={file} type="file" hidden aria-label={msg('file')} accept=".json,application/json"
        onChange={event => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void open(selected);
        }} />
      <button type="button" className={button} disabled={disabled} onClick={() => file.current?.click()}>
        <FileUp size={14} aria-hidden />{msg('file')}
      </button>
    </div>
    <textarea ref={area} className="dcc-skill-select h-16 resize-y !whitespace-pre-wrap py-2" value={text}
      aria-label={msg('paste')} placeholder={msg('paste')} spellCheck={false} disabled={disabled}
      onChange={event => {
        const input = event.currentTarget.value;
        if (input.length > presetBytes) { change(''); setNote('invalid'); }
        else change(input);
      }} />
    <div role="status" className="break-words py-1 leading-5 text-[var(--dcc-secondary)]">
      {note ? msg(note) : text.trim() && (!preset || plan?.kind === 'invalid') ? msg('invalid') : null}
      {preset && <p>{msg('preview')} · {preset.host} · {label(preset.phase)} · {agentId}</p>}
      {plan?.kind === 'context' && <p>{msg('context')}</p>}
      {plan?.kind === 'preview' && plan.exceedsLimit && <p>{label('limit')}</p>}
    </div>
    {plan?.kind === 'preview' && <>
      <ul className="mb-2 space-y-1">
        {plan.rows.map(({ pin, state }) => <li key={pinKey(pin)} className="break-words leading-5">
          ${pin.skillId} · {label(pin.group)} · {state === 'available' ? label('available') :
            msg(state === 'existing' ? 'existing' : state === 'disabled' ? 'skip' : 'waiting')}
        </li>)}
      </ul>
      <button type="button" className={button} data-apply-preset
        disabled={disabled || !plan.additions.length || plan.exceedsLimit} onClick={apply}>
        {msg('apply')} ({plan.additions.length})
      </button>
    </>}
    {text && <button type="button" className="min-h-9 px-2" onClick={() => change('')}>{msg('clear')}</button>}
  </details>;
}
