import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Cpu, UserRound } from 'lucide-react';
import { FocusIdentity } from '../../vendor/conversation/FocusChat.js';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';

interface Props {
  title: string;
  children: ReactNode;
  onProfile: () => void;
  onDcc: (anchor: React.RefObject<HTMLButtonElement | null>) => void;
}

export function AssistantMenu({title, children, onProfile, onDcc}: Props) {
  const {t} = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [focus, setFocus] = useState<'first' | 'last' | null>(null);
  return (
    <div className="min-w-0 max-w-full justify-self-start">
      <FocusIdentity ref={trigger} testId="chat-options" title={title}
        aria-label={t('chatMenu.options') + ' · ' + title}
        aria-haspopup="menu" aria-controls={focus ? id : undefined} aria-expanded={!!focus}
        onClick={() => setFocus(focus ? null : 'first')}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setFocus(event.key === 'ArrowUp' ? 'last' : 'first');
          }
        }}
      >
        {children}
      </FocusIdentity>
      <AnchoredPopover open={!!focus} id={id} role="menu" ariaLabel={t('chatMenu.options')}
        initialMenuFocus={focus ?? 'first'} onClose={() => setFocus(null)} anchorRef={trigger}
        side="bottom" margin={16} offset={4} estimatedHeight={88}
        className="dcc-scroll-thin w-56 overflow-y-auto rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-popover)] p-1">
        {([
          [UserRound, 'profile', onProfile],
          [Cpu, 'dcc', () => onDcc(trigger)],
        ] as const).map(([Icon, key, action]) => (
          <button key={key} type="button" role="menuitem" tabIndex={-1}
            onClick={() => {
              setFocus(null);
              trigger.current?.focus({preventScroll: true});
              action();
            }}
            className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-[var(--dcc-hover)] focus-visible:bg-[var(--dcc-active)] focus-visible:outline-none [@media(pointer:coarse)]:min-h-11">
            <Icon size={16} className="shrink-0 text-[var(--dcc-secondary)]" />
            <span className="min-w-0 flex-1 truncate">{t('chatMenu.' + key)}</span>
          </button>
        ))}
      </AnchoredPopover>
    </div>
  );
}
