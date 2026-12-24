import { useEffect, useState } from 'react';

export function CopyButton({ value, label, copy }: {
  value: string; label: string; copy?: (value: string) => void | Promise<void>;
}) {
  const [feedback, show] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => show(''), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);
  return <button className="dc-copy" type="button" aria-label={label} onClick={async () => {
    try {
      if (copy) await copy(value);
      else await navigator.clipboard.writeText(value);
      show('已复制');
    } catch {
      show('复制失败');
    }
  }}>
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <rect x="5.5" y="5.5" width="8.5" height="9" rx="1.7" />
      <path d="M3 11H2.8A1.3 1.3 0 0 1 1.5 9.7V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3" />
    </svg>
    <span aria-live="polite">{feedback || label}</span>
  </button>;
}
