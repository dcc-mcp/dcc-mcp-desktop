import {
  createContext, useContext, useId, useLayoutEffect, useMemo, useState, type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';

type Intent = { open: boolean };
type Choice = { intent?: Intent; open: boolean };
export type OutputChoices = Map<string, Choice>;
type Direction = 'expand' | 'collapse' | null;

interface FoldScope {
  intent?: Intent;
  track: (id: string, expanded: boolean) => () => void;
}

const Scope = createContext<FoldScope | null>(null);
const Action = createContext<{ direction: Direction; apply: (intent: Intent) => void } | null>(null);

/** Keep manual choices inside one turn. The last bulk choice also applies to later output. */
export function TurnOutputScope({ children }: { children?: ReactNode }) {
  const [intent, setIntent] = useState<Intent>();
  const [direction, setDirection] = useState<Direction>(null);
  const track = useMemo(() => {
    const visible = new Set<string>();
    const expanded = new Set<string>();
    const update = () => setDirection(
      !visible.size ? null : expanded.size ? 'collapse' : 'expand',
    );
    return (id: string, open: boolean) => {
      visible.add(id);
      if (open) expanded.add(id);
      update();
      return () => {
        visible.delete(id);
        expanded.delete(id);
        update();
      };
    };
  }, []);
  const scope = useMemo(() => ({ intent, track }), [intent, track]);
  const action = useMemo(() => ({ direction, apply: setIntent }), [direction]);

  return <Scope.Provider value={scope}>
    <Action.Provider value={action}>{children}</Action.Provider>
  </Scope.Provider>;
}

export function useOutputFold(
  defaultOpen = false, locked = false, previous?: OutputChoices, groupKey?: string,
) {
  const id = useId();
  const scope = useContext(Scope);
  const intent = scope?.intent;
  const track = scope?.track;
  const [choice, setChoice] = useState<Choice | undefined>(() => groupKey ? previous?.get(groupKey) : undefined);
  const open = locked || (choice && choice.intent === intent ? choice.open : intent?.open ?? defaultOpen);
  useLayoutEffect(() => {
    if (!locked && track) return track(id, open);
  }, [track, locked, id, open]);
  const select = (next: boolean) => {
    const value = { intent, open: next };
    if (groupKey) previous?.set(groupKey, value);
    setChoice(value);
  };
  return [open, select] as const;
}

export function TurnOutputAction() {
  const { t } = useTranslation();
  const action = useContext(Action);
  if (!action?.direction) return null;
  const expand = action.direction === 'expand';
  const Icon = expand ? ChevronsUpDown : ChevronsDownUp;
  const label = expand ? t('chat.fold.expandAll') : t('chat.fold.collapseAll');
  return (
    <button type="button" data-turn-fold={action.direction} aria-label={label} title={label}
      onClick={() => action.apply({ open: expand })}
      className="grid h-6 w-6 shrink-0 place-items-center whitespace-nowrap rounded-md transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus)]">
      <Icon size={15} aria-hidden="true" />
    </button>
  );
}
