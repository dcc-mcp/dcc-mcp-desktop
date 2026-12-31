import { useEffect, useMemo, useState } from 'react';
import { EyeOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { temporaryAgentEnrolled } from '../../../api/temporaryConversation';

type Props = {
  agent: string;
  origin: string;
  connection: number;
  scope: string;
  onOpen: () => void;
};

/** Only a trusted, enrolled local runtime may offer the private editor. */
export function TemporaryEntry({ agent, origin, connection, scope, onOpen }: Props) {
  const { t } = useTranslation();
  const target = useMemo(() => ({ agent, origin, connection, scope }), [agent, origin, connection, scope]);
  const [confirmed, setConfirmed] = useState<typeof target | null>(null);
  useEffect(() => {
    let current = true;
    void temporaryAgentEnrolled(target).then(enrolled => {
      if (current && enrolled) setConfirmed(target);
    });
    return () => { current = false; };
  }, [target]);
  if (confirmed !== target) return null;
  return (
    <button type="button" onClick={onOpen} data-testid="temporary-chat"
      className="flex w-full min-w-0 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]">
      <EyeOff size={14} className="shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{t('temporary.title')}</span>
      <span className="shrink-0 text-[11px] text-[var(--dcc-muted)]">{t('temporary.hint')}</span>
    </button>
  );
}
