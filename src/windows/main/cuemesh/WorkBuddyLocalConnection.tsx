import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { field, primary, read, secondary, type Connection, type Session } from './client';

interface Status { configured: boolean; authorized: boolean }
interface History { messages: Array<{ message_id: string; role: string; content: string[] }> }

// The callback is pasted by the user. Only accept the redirect issued for this
// authorization attempt, including any pre-existing registered query fields.
export function parseWorkBuddyCallback(value: string, redirect: string, expectedState: string) {
  const callback = new URL(value);
  const target = new URL(redirect);
  if (callback.origin !== target.origin || callback.pathname !== target.pathname || callback.hash ||
      callback.username || callback.password) throw new Error('回调地址与授权地址不匹配。');
  for (const [key, value] of target.searchParams) {
    if (callback.searchParams.getAll(key).join('\0') !== target.searchParams.getAll(key).join('\0'))
      throw new Error('回调地址与授权地址不匹配。');
  }
  const states = callback.searchParams.getAll('state');
  const codes = callback.searchParams.getAll('code');
  if (states.length !== 1 || states[0] !== expectedState || codes.length !== 1 || !codes[0])
    throw new Error('授权信息无效或已过期，请重新授权。');
  return { state: states[0], code: codes[0] };
}

export default function WorkBuddyLocalConnection({ connection, agentId, locked }: {
  connection: Connection; agentId: string; locked: boolean;
}) {
  const [status, setStatus] = useState<Status>();
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [redirect, setRedirect] = useState('');
  const [pending, setPending] = useState<{ redirect: string; state: string }>();
  const [callback, setCallback] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [content, setContent] = useState('');
  const [history, setHistory] = useState<History>();
  const [online, setOnline] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const actionPending = useRef(false);
  const connectionEpoch = useRef(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  function resetConversation() {
    setSessionId(''); setContent(''); setHistory(undefined); setOnline(undefined);
  }

  useLayoutEffect(() => {
    connectionEpoch.current += 1;
    actionPending.current = false;
    setBusy(false);
    return () => { connectionEpoch.current += 1; };
  }, [connection]);

  useEffect(() => {
    let active = true;
    const epoch = connectionEpoch.current;
    setStatus(undefined); setClientId(''); setSecret(''); setRedirect(''); setPending(undefined); setCallback(''); setSessionId(''); setContent('');
    setHistory(undefined); setOnline(undefined); setError(''); setNotice('');
    void read<Status>(connection, { kind: 'workbuddy_local_status' })
      .then((result) => { if (active && connectionEpoch.current === epoch) setStatus(result); })
      .catch(() => { if (active && connectionEpoch.current === epoch)
        setError('连接器需要启用令牌的本机 CueMesh 服务，且服务须支持 WorkBuddy 本地助理。'); });
    return () => { active = false; };
  }, [connection]);

  async function action(task: (isCurrent: () => boolean) => Promise<void>, failure: string) {
    if (actionPending.current || locked) return;
    const epoch = connectionEpoch.current;
    const isCurrent = () => connectionEpoch.current === epoch;
    actionPending.current = true; setBusy(true); setError(''); setNotice('');
    try { await task(isCurrent); } catch { if (isCurrent()) setError(failure); }
    finally {
      if (isCurrent()) { actionPending.current = false; setBusy(false); }
    }
  }

  function configure(event: FormEvent) {
    event.preventDefault();
    void action(async (isCurrent) => {
      const result = await read<Status>(connection, { kind: 'workbuddy_local_configure', client_id: clientId.trim(),
        client_secret: secret || null, redirect_uri: redirect.trim() });
      if (!isCurrent()) return;
      resetConversation(); setSecret(''); setPending(undefined); setCallback('');
      setStatus(result); setNotice('应用配置已保存到当前服务进程，请完成授权。');
    }, '配置失败，请检查应用 ID、密钥和注册的回调地址。');
  }

  function authorize() {
    void action(async (isCurrent) => {
      const result = await read<{ authorization_url: string }>(connection, { kind: 'workbuddy_local_authorize' });
      if (!isCurrent()) return;
      const url = new URL(result.authorization_url);
      const state = url.searchParams.get('state');
      const target = url.searchParams.get('redirect_uri');
      if (!state || !target) throw new Error('Invalid authorization');
      await invoke('open_workbuddy_consent', { url: result.authorization_url });
      if (!isCurrent()) return;
      setPending({ state, redirect: target }); setCallback('');
      setNotice('请在 WorkBuddy 完成授权，然后粘贴回调地址。授权请求十分钟内有效。');
    }, '无法开始授权，请检查应用配置或重新尝试。');
  }

  function exchange(event: FormEvent) {
    event.preventDefault();
    if (!pending) return;
    void action(async (isCurrent) => {
      const payload = parseWorkBuddyCallback(callback, pending.redirect, pending.state);
      const result = await read<Status>(connection, { kind: 'workbuddy_local_exchange', ...payload });
      if (!isCurrent()) return;
      resetConversation(); setStatus(result); setPending(undefined); setCallback(''); setNotice('授权已完成，可检查在线状态并提交文本。');
    }, '授权未完成或已过期，请重新授权并检查回调地址。');
  }

  function send(event: FormEvent) {
    event.preventDefault();
    if (!content.trim()) return;
    void action(async (isCurrent) => {
      let current = sessionId;
      if (!current) {
        current = (await read<Session>(connection, { kind: 'create_session', agent_id: agentId })).id;
        if (!isCurrent()) return;
        setSessionId(current);
      }
      // A send is never cancelled. Once started, its delivery outcome may already
      // have changed remote state, so a stale response only skips local UI updates.
      if (!isCurrent()) return;
      const receipt = await read<{ status: string }>(connection, { kind: 'workbuddy_local_send', session_id: current, content });
      if (!isCurrent()) return;
      if (receipt.status !== 'submitted') throw new Error('Unexpected receipt');
      setContent(''); setNotice('文本已提交给 WorkBuddy；这不是回复完成的确认。');
    }, '提交未确认：消息可能已经送达。请先检查 WorkBuddy 历史，再决定是否手动重试。');
  }

  return <section aria-label="WorkBuddy 本地助理" className="space-y-3 rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
    <h5 className="text-sm font-semibold">WorkBuddy 本地助理</h5>
    <p className="text-xs text-[var(--dcc-muted)]">使用自己的第三方应用授权。设备由 WorkBuddy 选择；账号历史无法关联到单次请求，也不支持模型、思考强度和远端取消。</p>
    {notice && <p role="status" className="text-sm text-[#d9f99d]">{notice}</p>}
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    <p className="text-xs text-[var(--dcc-muted)]">{status ? status.authorized ? '已授权' : status.configured ? '已配置，等待授权' : '尚未配置' : error ? '连接不可用' : '正在检查连接'}</p>
    {status && <>
    <form onSubmit={configure} className="space-y-2">
      <label className="block text-xs text-[var(--dcc-muted)]">应用 ID<input className={field} required value={clientId} onChange={(e) => setClientId(e.target.value)} /></label>
      <label className="block text-xs text-[var(--dcc-muted)]">应用密钥<input className={field} type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></label>
      <label className="block text-xs text-[var(--dcc-muted)]">已注册的回调地址<input className={field} type="url" required value={redirect} onChange={(e) => setRedirect(e.target.value)} /></label>
      <p className="text-xs text-[var(--dcc-muted)]">密钥只保存在 CueMesh 进程内，重启后需要重新填写；留空时使用服务端环境变量。</p>
      <button className={secondary} disabled={locked || busy}>保存应用配置</button>
    </form>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={primary} disabled={locked || busy || !status?.configured} onClick={authorize}>打开授权页面</button>
      <button type="button" className={secondary} disabled={locked || busy || !status?.configured} onClick={() => void action(async (isCurrent) => {
        const result = await read<Status>(connection, { kind: 'workbuddy_local_clear' });
        if (!isCurrent()) return;
        setStatus(result); resetConversation();
        setClientId(''); setSecret(''); setRedirect(''); setPending(undefined); setCallback('');
        setNotice('连接配置和授权已清除。');
      }, '清除连接失败。')}>清除连接</button>
    </div>
    {pending && <form onSubmit={exchange} className="space-y-2">
      <label className="block text-xs text-[var(--dcc-muted)]">授权后的完整回调地址<input className={field} required value={callback} onChange={(e) => setCallback(e.target.value)} /></label>
      <div className="flex gap-2"><button className={primary} disabled={locked || busy}>完成授权</button>
        <button type="button" className={secondary} disabled={locked || busy} onClick={() => void action(async (isCurrent) => {
          await read<Status>(connection, { kind: 'workbuddy_local_cancel_authorization' });
          if (!isCurrent()) return;
          setPending(undefined); setCallback('');
        }, '取消授权失败。')}>取消</button></div>
    </form>}
    {status?.authorized && <>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={secondary} disabled={locked || busy} onClick={() => void action(async (isCurrent) => {
          const result = await read<{ online: boolean }>(connection, { kind: 'workbuddy_local_online' });
          if (isCurrent()) setOnline(result.online);
        }, '无法检查在线状态，授权可能已过期。')}>检查在线状态</button>
        {online !== undefined && <span className="text-xs text-[var(--dcc-muted)]">{online ? 'WorkBuddy 在线' : 'WorkBuddy 不在线'}</span>}
        <button type="button" className={secondary} disabled={locked || busy} onClick={() => void action(async (isCurrent) => {
          const result = await read<History>(connection, { kind: 'workbuddy_local_history', limit: 20, offset: 0 });
          if (isCurrent()) setHistory(result);
        }, '无法读取账号历史，授权可能已过期。')}>查看账号历史</button>
      </div>
      <form onSubmit={send} className="space-y-2">
        <label className="block text-xs text-[var(--dcc-muted)]">提交给本地助理<textarea className={field} rows={3} value={content} onChange={(e) => setContent(e.target.value)} /></label>
        <button className={primary} disabled={locked || busy || !content.trim()}>提交文本</button>
      </form>
      {history && <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3"><h6 className="text-sm font-semibold">WorkBuddy 账号历史</h6>
        <p className="text-xs text-[var(--dcc-muted)]">以下是账号级历史，并非当前请求的实时回复。</p>
        {history.messages.length === 0 && <p className="text-xs text-[var(--dcc-muted)]">暂无历史。</p>}
        {history.messages.map((item, index) => <div key={`${item.message_id}-${index}`} className="text-sm"><span className="text-xs text-[var(--dcc-muted)]">{item.role}</span><p className="whitespace-pre-wrap">{item.content.join('\n')}</p></div>)}
      </div>}
    </>}
    </>}
  </section>;
}
