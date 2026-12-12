import { useLayoutEffect, type PropsWithChildren } from 'react';

export function StartupCommit({ children, onCommit }: PropsWithChildren<{ onCommit: () => void }>) {
  useLayoutEffect(() => { onCommit(); }, [onCommit]);
  return children;
}
