import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUp, EyeOff, X } from 'lucide-react';
import {
  TemporaryChat, temporaryFault, temporaryLifetime, temporaryMaxTurns, type TemporaryFault, type TemporaryTarget,
} from '../../../api/temporaryConversation';
import { useOverlayOcclusion } from '../../../lib/useOverlayOcclusion';
import './temporaryConversation.css';

type Phase = 'opening' | 'ready' | 'sending' | 'limit' | TemporaryFault;
type Message = { role: 'user' | 'assistant'; text: string };

export default function TemporaryConversation({ target, dismiss }: { target: TemporaryTarget; dismiss: () => void }) {
  const { t } = useTranslation();
  const title = useId();
  const hint = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const session = useRef<TemporaryChat | null>(null);
  const sending = useRef(false);
  const [messages, update] = useState<Message[]>([]);
  const [draft, edit] = useState('');
  const [phase, setPhase] = useState<Phase>('opening');
  useOverlayOcclusion(true);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node?.showModal) {
      dismiss();
      return;
    }
    node.showModal();
    const chat = new TemporaryChat(target);
    session.current = chat;
    const close = () => {
      session.current = null;
      chat.close();
      dismiss();
    };
    const hide = () => {
      if (document.visibilityState === 'hidden') close();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', close);
    // Defer one microtask so a discarded mount cannot create a native conversation.
    void Promise.resolve().then(async () => {
      if (session.current !== chat) return;
      try {
        await chat.open();
        if (session.current === chat) setPhase('ready');
      } catch (error) {
        if (session.current === chat) setPhase(temporaryFault(error));
      }
    });
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', close);
      session.current = null;
      chat.close();
      node.close();
    };
  }, [target, dismiss]);

  useEffect(() => {
    const timer = window.setTimeout(dismiss, temporaryLifetime);
    return () => window.clearTimeout(timer);
  }, [dismiss, phase, messages.length]);

  useLayoutEffect(() => {
    if (phase === 'ready') input.current?.focus({ preventScroll: true });
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages.length, phase]);

  const ready = phase === 'ready';
  const pending = phase === 'opening' || phase === 'sending';
  const long = new TextEncoder().encode(draft).length > 32768;
  const allowed = ready && !!draft.trim() && !long;
  async function send() {
    const chat = session.current;
    if (!chat || sending.current || !allowed) return;
    sending.current = true;
    const text = draft;
    setPhase('sending');
    edit('');
    update(list => [...list, { role: 'user', text }]);
    try {
      const reply = await chat.send(text);
      if (session.current !== chat) return;
      update(list => [...list, { role: 'assistant', text: reply }]);
      if (messages.length + 2 >= temporaryMaxTurns * 2) {
        chat.close();
        setPhase('limit');
      } else {
        setPhase('ready');
      }
    } catch (error) {
      if (session.current === chat) setPhase(temporaryFault(error));
    } finally {
      sending.current = false;
    }
  }

  return <dialog ref={dialog} className="dcc-temporary" aria-labelledby={title} aria-describedby={hint}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onPaste={event => event.stopPropagation()}
    onDrop={event => { event.preventDefault(); event.stopPropagation(); }}>
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-w-0 shrink-0 items-center gap-2.5">
        <EyeOff size={17} className="shrink-0" aria-hidden />
        <h2 id={title} className="shrink-0 whitespace-nowrap text-sm font-semibold">{t('temporary.title')}</h2>
        <span title={target.label} className="min-w-0 flex-1 truncate text-xs text-[var(--dcc-secondary)]">{target.label}</span>
        <button type="button" aria-label={t('temporary.close')} title={t('temporary.close')} onClick={dismiss}
          className="inline-grid size-8 shrink-0 place-items-center whitespace-nowrap rounded-lg hover:bg-[var(--dcc-hover)]">
          <X size={16} aria-hidden />
        </button>
      </header>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--dcc-secondary)]" id={hint}>{t('temporary.details')}</p>
      <div ref={log} className="dcc-scroll-thin my-3 min-h-0 flex-1 space-y-3 overflow-y-auto" role="log"
        aria-label={t('temporary.title')}>
        {messages.map((message, index) =>
          <p key={index} data-speaker={message.role} className="dcc-temporary-line">{message.text}</p>)}
        {ready && !messages.length && <p className="py-7 text-center text-sm text-[var(--dcc-muted)]">{t('temporary.ready')}</p>}
      </div>
      {!ready && <p className="pb-3 text-sm text-[var(--dcc-secondary)]" role={pending || phase === 'limit' ? 'status' : 'alert'}>
        {t('temporary.' + phase)}
      </p>}
      {long && <p role="alert" className="pb-2 text-xs text-[var(--dcc-secondary)]">{t('temporary.long')}</p>}
      {(ready || phase === 'sending') && <div className="dcc-temporary-editor flex shrink-0 items-end gap-2 p-2">
        <textarea ref={input} rows={2} maxLength={32768} autoCorrect="off" autoComplete="off"
          spellCheck={false} disabled={!ready} aria-label={t('temporary.prompt')} placeholder={t('temporary.prompt')}
          className="dcc-scroll-thin min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-sm"
          value={draft} onChange={event => edit(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229 || event.repeat) return;
            event.preventDefault();
            void send();
          }} />
        <button type="button" className="inline-grid size-8 shrink-0 place-items-center whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] disabled:opacity-40"
          onClick={() => void send()} disabled={!allowed} title={t('temporary.send')} aria-label={t('temporary.send')}>
          <ArrowUp size={16} aria-hidden />
        </button>
      </div>}
    </div>
  </dialog>;
}
