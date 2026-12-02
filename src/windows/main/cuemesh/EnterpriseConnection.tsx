import { useState, type FormEvent } from 'react';
import { field, primary, secondary } from './client';

export interface EnterpriseCredentials { url: string; session: string; token: string }

export default function EnterpriseConnection({ configured, source, locked, onSave, onClear }: {
  configured: boolean;
  source?: 'memory' | 'environment' | 'disabled' | 'unconfigured';
  locked: boolean;
  onSave: (credentials: EnterpriseCredentials) => Promise<void>;
  onClear: () => Promise<void>;
}) {
  const [credentials, setCredentials] = useState<EnterpriseCredentials>({ url: '', session: '', token: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || locked) return;
    setBusy(true); setNotice(''); setError('');
    try {
      await onSave({ url: credentials.url.trim(), session: credentials.session.trim(), token: credentials.token.trim() });
      setCredentials({ url: '', session: '', token: '' });
      setNotice('配置已保存到当前网关进程，发送消息时会验证认证。');
    } catch {
      setError('保存失败，请检查地址、会话 ID 和令牌，然后重试。');
    } finally { setBusy(false); }
  }

  async function clear() {
    if (busy || locked) return;
    setBusy(true); setNotice(''); setError('');
    try {
      await onClear();
      setCredentials({ url: '', session: '', token: '' });
      setNotice('运行期连接配置已清除。');
    } catch { setError('清除失败，请检查网关连接后重试。'); }
    finally { setBusy(false); }
  }

  return <form onSubmit={save} className="space-y-3 rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4"
    aria-label="WorkBuddy Enterprise 连接">
    <h5 className="text-sm font-semibold">WorkBuddy Enterprise 连接</h5>
    <p className="text-xs text-[var(--dcc-muted)]">使用已有 Agent 会话；不会创建云会话。此处输入只保存在当前网关进程中；重启后需重新输入，或恢复已有的环境变量配置。</p>
    <p className="text-xs text-[var(--dcc-muted)]">{configured ? `已通过${source === 'environment' ? '环境变量' : '当前网关进程'}配置；认证将在发送消息时检查。` : '尚未配置。'}</p>
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">Agent 地址
      <input className={field} type="url" required autoComplete="off" value={credentials.url}
        placeholder="https://…ma.workbuddy.cn" onChange={(event) => setCredentials({ ...credentials, url: event.target.value })} />
    </label>
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">已有会话 ID
      <input className={field} required autoComplete="off" value={credentials.session}
        onChange={(event) => setCredentials({ ...credentials, session: event.target.value })} />
    </label>
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">用户访问令牌
      <input className={field} type="password" required autoComplete="off" value={credentials.token}
        onChange={(event) => setCredentials({ ...credentials, token: event.target.value })} />
    </label>
    {notice && <p role="status" className="text-xs text-[var(--dcc-muted)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
    <div className="flex gap-2">
      <button className={primary} disabled={locked || busy || !credentials.url.trim() || !credentials.session.trim() || !credentials.token.trim()}>保存连接</button>
      {configured && <button type="button" className={secondary} disabled={locked || busy} onClick={() => void clear()}>清除连接</button>}
    </div>
  </form>;
}
