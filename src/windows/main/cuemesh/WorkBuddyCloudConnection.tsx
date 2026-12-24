import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { field, primary, secondary } from './client';

export interface WorkBuddyCloudCredentials {
  task_id: string;
  access_token: string;
  delegated_acp_host?: string;
}

type CredentialSource = 'memory' | 'environment' | 'disabled' | 'unconfigured';

const EMPTY_CREDENTIALS = { taskId: '', accessToken: '', delegatedAcpHost: '' };

function statusMessage(configured: boolean, source?: CredentialSource) {
  if (source === 'disabled') return '连接已清除，可以重新配置。';
  if (!configured) return '尚未配置已有 WorkBuddy Cloud 任务。';
  if (source === 'environment') return '已通过环境变量配置；现有凭据不会显示在表单中。';
  if (source === 'memory') return '已配置到当前 daemon 内存；现有凭据不会显示在表单中。';
  return '已配置；现有凭据不会显示在表单中。';
}

export default function WorkBuddyCloudConnection({
  configured,
  source,
  locked,
  onSave,
  onClear,
}: {
  configured: boolean;
  source?: CredentialSource;
  locked: boolean;
  onSave: (credentials: WorkBuddyCloudCredentials) => Promise<void>;
  onClear: () => Promise<void>;
}) {
  const [credentials, setCredentials] = useState(EMPTY_CREDENTIALS);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const actionPending = useRef(false);
  const unavailable = locked;
  const controlsDisabled = unavailable || busy;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actionPending.current = false;
    };
  }, []);

  function updateCredential(key: keyof typeof credentials, value: string) {
    if (actionPending.current || unavailable) return;
    setCredentials((current) => ({ ...current, [key]: value }));
    setNotice('');
    setError('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (actionPending.current || unavailable) return;

    const taskId = credentials.taskId.trim();
    const accessToken = credentials.accessToken.trim();
    if (!taskId || !accessToken) return;

    const delegatedAcpHost = credentials.delegatedAcpHost.trim();
    const credentialsToSave: WorkBuddyCloudCredentials = {
      task_id: taskId,
      access_token: accessToken,
    };
    if (delegatedAcpHost) credentialsToSave.delegated_acp_host = delegatedAcpHost;

    actionPending.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await onSave(credentialsToSave);
      if (!mounted.current) return;
      setCredentials(EMPTY_CREDENTIALS);
      setNotice('WorkBuddy Cloud 任务连接已保存到当前 daemon 内存。');
    } catch {
      if (mounted.current) setError('无法保存 WorkBuddy Cloud 连接，请检查输入后重试。');
    } finally {
      actionPending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function clear() {
    if (actionPending.current || unavailable || !configured) return;

    actionPending.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await onClear();
      if (!mounted.current) return;
      setNotice('WorkBuddy Cloud 任务连接已清除。');
    } catch {
      if (mounted.current) setError('无法清除 WorkBuddy Cloud 连接，请稍后重试。');
    } finally {
      actionPending.current = false;
      if (mounted.current) {
        setCredentials(EMPTY_CREDENTIALS);
        setBusy(false);
      }
    }
  }

  return <form onSubmit={save} aria-label="WorkBuddy Cloud 连接" aria-busy={busy}
    className="space-y-3 rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
    <h5 className="text-sm font-semibold">WorkBuddy Cloud 已有任务</h5>
    <p className="text-xs text-[var(--dcc-muted)]">仅连接已有云任务，不会创建任务。任务会绑定首个使用它的会话；更换任务时需要新建会话。</p>
    <p className="text-xs text-[var(--dcc-muted)]">认证只在首次发送消息时验证。任务 ID 和访问令牌仅保存在当前 daemon 内存中；daemon 重启后需要重新填写。</p>
    <p className="text-xs text-[var(--dcc-muted)]">{statusMessage(configured, source)}</p>
    {locked && <p className="text-xs text-[var(--dcc-muted)]">连接设置当前已锁定。</p>}
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">已有云任务 ID
      <input className={field} name="workbuddy-cloud-task-id" required autoComplete="off"
        disabled={controlsDisabled} value={credentials.taskId}
        onChange={(event) => updateCredential('taskId', event.target.value)} />
    </label>
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">用户访问令牌
      <input className={field} name="workbuddy-cloud-access-token" type="password" required autoComplete="off"
        disabled={controlsDisabled} value={credentials.accessToken}
        onChange={(event) => updateCredential('accessToken', event.target.value)} />
    </label>
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">委派 ACP 主机（可选）
      <input className={field} name="workbuddy-cloud-delegated-acp-host" inputMode="url"
        autoComplete="off" spellCheck={false} disabled={controlsDisabled} value={credentials.delegatedAcpHost}
        placeholder="留空时仅允许官方主机" onChange={(event) => updateCredential('delegatedAcpHost', event.target.value)} />
    </label>
    <p className="text-xs text-[var(--dcc-muted)]">委派 ACP 主机由后端校验；留空时仅允许官方主机。</p>
    {notice && <p role="status" className="text-xs text-[var(--dcc-muted)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
    <div className="flex gap-2">
      <button type="submit" className={primary}
        disabled={controlsDisabled || !credentials.taskId.trim() || !credentials.accessToken.trim()}>
        {busy ? '处理中…' : '保存连接'}
      </button>
      {configured && <button type="button" className={secondary} disabled={controlsDisabled}
        onClick={() => void clear()}>清除连接</button>}
    </div>
  </form>;
}
