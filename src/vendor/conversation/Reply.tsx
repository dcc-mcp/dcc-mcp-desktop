import { lazy, Suspense, useDeferredValue, type ReactNode } from 'react';
import { ActivityDots, useVisibleActivity } from './ActivityDots.js';
import { CopyButton } from './CopyButton.js';
import { Gallery } from './Gallery.js';
import type { Picture } from './images.js';

const Markdown = lazy(() => import('./Markdown.js'));

export function StreamStatus({ label, busy = true }: { label: string; busy?: boolean }) {
  const visible = useVisibleActivity(busy && !!label);
  if (!label || (busy && !visible)) return null;
  return <p className="av-run-status" role="status" aria-live="polite">
    {busy && <ActivityDots />}{label}
  </p>;
}

export interface ReplyProps {
  text: string;
  running: boolean;
  waiting: string;
  showActivityDots?: boolean;
  copy: string;
  pictures?: readonly Picture[];
  activity?: ReactNode;
}

/** Host adapters own permissions, the message projection and tool disclosure controls. */
export function ConversationReply({ text, running, waiting, copy, pictures, activity, showActivityDots = true }: ReplyProps) {
  const deferred = useDeferredValue(text);
  // A replacement or the final frame must never lag behind a previous partial.
  const visible = running && text.startsWith(deferred) ? deferred : text;
  return <div className="dc-reply" data-streaming={running}>
    {activity}
    {visible && <div className="av-agent-reply dc-prose" aria-busy={running && showActivityDots}>
      <Suspense fallback={<div className="av-agent-user-text">{visible}</div>}>
        <Markdown content={visible} />
      </Suspense>
    </div>}
    {pictures && <Gallery pictures={pictures} />}
    {running ? <StreamStatus label={waiting} busy={showActivityDots} />
      : text.trim() && <CopyButton value={text} label={copy} />}
  </div>;
}

export function ComposerHint() {
  return <span className="dc-hint"><kbd>Enter</kbd> 发送 <kbd>Shift + Enter</kbd> 换行</span>;
}
