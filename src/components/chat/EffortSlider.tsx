import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Infinity as InfinityIcon, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ModelOptionItem } from '../../types/workbench';
import { effortLabel, effortScale, effortTone } from '../../lib/effortScale';
import './effortSlider.css';

type Props = {
  options: readonly ModelOptionItem[];
  value: string;
  label: string;
  disabled?: boolean;
  onCommit(value: string): void;
};

/** Drag changes the local preview only. Persist the release once, even in WebView2. */
export function EffortSlider(props: Props) {
  const { levels, modes } = effortScale(props.options);
  if (levels.length <= 1 && modes.length) {
    // Binary and default toggles have no ordered range. Show each advertised option only once.
    const options = props.options.filter(item => !item.disabled);
    return <fieldset className="dcc-picker-effort" aria-label={props.label} disabled={props.disabled}>
      <div className="dcc-effort-caption">
        <Zap size={14} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
        {options.map(item => <button type="button" key={item.value} aria-pressed={item.value === props.value}
          disabled={props.disabled || item.value === props.value} onClick={() => props.onCommit(item.value)}
          title={item.label}><span className="min-w-0 truncate">{effortLabel(item)}</span></button>)}
      </div>
    </fieldset>;
  }
  const identity = JSON.stringify(props.options.map(option => option.value));
  return levels.length || modes.length ? <Range key={identity} {...props} options={levels} modes={modes} /> : null;
}

function Range({ options, modes, value, label, disabled, onCommit }: Props & { modes: ModelOptionItem[] }) {
  const { t } = useTranslation();
  const labelId = useId();
  const selected = options.findIndex(item => item.value === value);
  const last = options.length - 1;
  const pointer = useRef<number | null>(null);
  const pending = useRef<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const index = preview ?? selected;
  const mode = modes.find(item => item.value === value);
  const name = index < 0 ? effortLabel(mode) || t('voiceSettings.effortAuto', 'Auto') : effortLabel(options[index]);
  const position = index < 0 || last < 1 ? 0 : index / last;
  const locked = disabled || last < 1;

  function commit(at: number) {
    if (disabled || !Number.isInteger(at) || !options[at] || at === selected || pending.current === at) return;
    pending.current = at;
    queueMicrotask(() => { if (pending.current === at) pending.current = null; });
    onCommit(options[at].value);
  }

  function step(event: PointerEvent<HTMLInputElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const half = Math.min(13, bounds.width / 2);
    const ratio = (event.clientX - bounds.left - half) / Math.max(1, bounds.width - 2 * half);
    return Math.round(Math.max(0, Math.min(1, ratio)) * last);
  }

  function cancel() {
    pointer.current = null;
    setPreview(null);
  }

  useLayoutEffect(() => { pointer.current = null; setPreview(null); }, [disabled, value]);

  const change = (raw: string) => {
    if (pointer.current == null && raw !== '') commit(Number(raw));
  };

  const tone = effortTone(options, options[index]?.value ?? '');
  const highest = t('composerPanel.effortPeak', { level: effortLabel(options[last]) });
  return <fieldset disabled={disabled} className="dcc-picker-effort" data-motion="system" data-effort={options[index]?.value ?? value}
    data-tone={tone} data-peak={tone === 'peak' || undefined} style={{ '--effort-position': position } as CSSProperties}>
    <legend id={labelId} className="sr-only">{label}</legend>
    <div className="dcc-effort-caption">
      {last > 0 || (last === 0 && modes.length > 0) ? <button type="button" data-testid="effort-peak" className="dcc-effort-jump"
        aria-label={highest} title={highest} disabled={disabled || selected === last}
        onClick={() => commit(last)}>
        <Zap size={14} fill="currentColor" aria-hidden />
      </button> : <Zap size={14} fill="currentColor" aria-hidden />}
      <span className="min-w-0 truncate">{label}</span>
      {index >= 0 && <output className="min-w-0 truncate tabular-nums" aria-live="off">{name}</output>}
      {last > 0 && index >= 0 && <span aria-hidden className="dcc-effort-count tabular-nums">{index + 1}/{last + 1}</span>}
      {modes.map(item => <button key={item.value} type="button" aria-pressed={item.value === value}
        disabled={disabled || item.value === value} title={item.label} onClick={() => onCommit(item.value)}>
        <span className="min-w-0 truncate">{effortLabel(item)}</span>
      </button>)}
    </div>
    {last >= 0 && <div className="dcc-effort-range" dir="ltr" hidden={last === 0}>
      <div className="dcc-effort-track" aria-hidden>
        <div className="dcc-effort-fill"><i className="dcc-effort-stream" /></div>
        <div className="dcc-effort-stops">
          {options.map((option, i) => <i key={option.value} data-active={i <= index} />)}
        </div>
        <div className="dcc-effort-thumb">
          {options[index]?.value === 'persistent' ? <InfinityIcon size={16} /> : <Zap size={13} fill="currentColor" />}
        </div>
      </div>
      <input data-testid="effort-slider" type="range" min={0} max={last} step={1}
        disabled={locked} value={Math.max(0, index)} aria-labelledby={labelId} aria-valuetext={name}
        onInput={event => change(event.currentTarget.value)}
        onChange={event => change(event.currentTarget.value)}
        onPointerDown={event => {
          if (locked || event.button !== 0 || event.isPrimary === false || pointer.current !== null) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          pointer.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          setPreview(step(event));
        }}
        onPointerMove={event => {
          if (pointer.current === event.pointerId) setPreview(step(event));
        }}
        onPointerUp={event => {
          if (pointer.current !== event.pointerId) return;
          const next = step(event);
          cancel();
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          commit(next);
        }}
        onLostPointerCapture={event => { if (pointer.current === event.pointerId) cancel(); }}
        onPointerCancel={event => { if (pointer.current === event.pointerId) cancel(); }}
        onKeyDown={event => {
          if (event.key === 'Escape' && pointer.current !== null) {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
      />
    </div>}
  </fieldset>;
}
