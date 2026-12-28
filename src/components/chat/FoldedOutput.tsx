import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ChevronRight, CodeXml, Copy, TerminalSquare, WrapText } from 'lucide-react';
import { useOutputFold } from './TurnOutputScope';
import './foldedOutput.css';

export function longOutput(text: string, lines: number) {
  return lines > 10 || text.length > 800;
}

interface Props {
  text: string;
  label: string;
  lines: number;
  renderCode?: (wrap: boolean) => ReactNode;
}

/** One mounted control owns the choice, independent of the growing text and its line count. */
export function FoldedOutput({ text, label, lines, renderCode }: Props) {
  const { t } = useTranslation();
  const bodyId = useId();
  const [open, setOpen] = useOutputFold();
  const [wrap, setWrap] = useState(true);
  const [feedback, setFeedback] = useState<'copied' | 'failed'>();
  const copyAttempt = useRef(0);
  useEffect(() => {
    copyAttempt.current++;
    setFeedback(undefined);
  }, [text]);
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(undefined), 1500);
    return () => clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    const attempt = ++copyAttempt.current;
    try {
      await navigator.clipboard.writeText(text);
      if (attempt === copyAttempt.current) setFeedback('copied');
    } catch {
      if (attempt === copyAttempt.current) setFeedback('failed');
    }
  }

  const size = t('chat.fold.lines', { count: lines, defaultValue: lines === 1 ? '1 line' : `${lines} lines` });
  const toggle = open
    ? t('chat.fold.hide', { label, defaultValue: 'Collapse {{label}}' })
    : t('chat.fold.show', { label, defaultValue: 'Expand {{label}}' });
  const copyLabel = t('chat.fold.copy', { label, defaultValue: 'Copy {{label}}' });
  const copyState = feedback === 'copied' ? t('chat.copied', 'Copied')
    : feedback === 'failed' ? t('chat.fold.copyFailed', 'Copy failed') : '';
  const wrapLabel = wrap ? t('chat.fold.noWrap', 'Disable wrapping') : t('chat.fold.wrap', 'Wrap lines');
  const Icon = renderCode ? CodeXml : TerminalSquare;
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div className="dcc-output-fold">
      <div className="dcc-output-bar">
        <button type="button" data-output-toggle={true} aria-expanded={open} aria-controls={open ? bodyId : undefined}
          aria-label={`${toggle}, ${size}`} title={toggle} onClick={() => setOpen(!open)}>
          <Icon size={16} aria-hidden="true" />
          <span className="dcc-output-language">{label}</span>
          <span className="dcc-output-count">{size}</span>
          <Chevron size={14} aria-hidden="true" />
        </button>
        {open && renderCode && (
          <button type="button" aria-label={wrapLabel} title={wrapLabel} aria-pressed={wrap}
            onClick={() => setWrap(value => !value)}>
            <WrapText size={15} aria-hidden="true" />
          </button>
        )}
        <button type="button" data-output-copy={true} title={copyState || copyLabel}
          aria-label={copyState || copyLabel} onClick={copy}>
          {feedback === 'copied' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
        <span className="sr-only" role="status">{copyState}</span>
      </div>
      {open && (
        <div id={bodyId} className="dcc-output-body">
          {renderCode ? renderCode(wrap) : <pre>{text}</pre>}
        </div>
      )}
    </div>
  );
}
