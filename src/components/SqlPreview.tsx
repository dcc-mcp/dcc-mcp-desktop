import { useState } from 'react';
import { Copy } from 'lucide-react';

export default function SqlPreview({ sql }: { sql: string }) {
  const [copied, setCopied] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(sql);
      setCopied('已复制');
    } catch {
      setCopied('可选中文本后复制。');
    }
  }
  return <details className="rounded-md border border-[#2c2c31] px-3 py-2 text-[12px]" onToggle={() => setCopied('')}>
    <summary className="cursor-pointer text-[#d4d4d8]">生成查询 SQL</summary>
    <pre className="mt-2 overflow-auto rounded bg-[#121214] p-2 text-[11px] text-[#c3cade]">{sql}</pre>
    <div className="mt-2 flex items-center gap-2">
      <button type="button" onClick={() => void copy()} className="flex items-center gap-1.5 rounded border border-[#35353b] px-2 py-1 hover:bg-[#242429]">
        <Copy size={12} aria-hidden />复制 SQL
      </button>
      <span role="status" className="text-[#a1a1aa]">{copied}</span>
    </div>
  </details>;
}
