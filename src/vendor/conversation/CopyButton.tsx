import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';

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
    <Copy size={14} aria-hidden />
    <span aria-live="polite">{feedback || label}</span>
  </button>;
}
