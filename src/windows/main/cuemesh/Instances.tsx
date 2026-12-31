import { useState, type FormEvent } from 'react';
import { CuemeshMark } from '@auroraview/icons/brand/cuemesh-mark';
import { Laptop, Plus, Server } from 'lucide-react';
import { errorMessage, field, primary, secondary } from './client';
import { instanceAddress, localDefaultAddress, localInstanceId, type RemoteInstance } from './instanceProfiles';

interface Props {
  instances: RemoteInstance[];
  activeId?: string;
  connectingId?: string;
  localAddress?: string;
  localRequiresToken: boolean;
  locked: boolean;
  onConnect: (id: string, token?: string) => void;
  onSave: (instance: RemoteInstance, token: string) => void;
  onRemove: (id: string) => void;
}

export default function CueMeshInstances({
  instances, activeId, connectingId, localAddress, localRequiresToken, locked, onConnect, onSave, onRemove,
}: Props) {
  const [localToken, setLocalToken] = useState('');
  const [editing, setEditing] = useState<RemoteInstance>();
  const [token, setToken] = useState('');
  const [error, setError] = useState('');

  function edit(instance?: RemoteInstance) {
    setEditing(instance ?? { id: crypto.randomUUID(), name: '', baseUrl: '' });
    setToken('');
    setError('');
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || locked) return;
    try {
      const name = editing.name.trim();
      if (!name) throw new Error('请输入 CueMesh 实例名称。');
      onSave({ id: editing.id, name, baseUrl: instanceAddress(editing.baseUrl) }, token.trim());
      setEditing(undefined);
      setToken('');
      setError('');
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function remove(id: string) {
    try {
      onRemove(id);
      if (editing?.id === id) setEditing(undefined);
      setError('');
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function connectionLabel(id: string) {
    if (connectingId === id) return '连接中…';
    return activeId === id ? '重新连接' : '连接';
  }

  return <section className="cm-instance-settings" aria-label="CueMesh 实例设置">
    <div className="cm-gateway-attribution" aria-label="CueMesh 网关服务">
      <CuemeshMark size={30} decorative />
      <div>
        <strong>CueMesh 网关服务</strong>
        <p>Agent 对话、工作区与 DCC 连接由你选择的 CueMesh 实例提供。</p>
      </div>
    </div>
    <div className="cm-instance-settings-header">
      <h2>CueMesh 实例</h2>
      <button type="button" className={secondary} disabled={locked} onClick={() => edit()}>
        <Plus size={14} aria-hidden /> 添加远端实例
      </button>
    </div>
    <div className="cm-instance-card">
      <Laptop size={18} aria-hidden />
      <div className="cm-instance-details">
        <strong>本机{activeId === localInstanceId && <small className="cm-instance-active">已连接</small>}</strong>
        <small title={localAddress}>{localAddress || '自动发现本机服务'}</small>
      </div>
      <button type="button" className={secondary} disabled={locked}
        onClick={() => { onConnect(localInstanceId, localToken || undefined); setLocalToken(''); }}>
        {connectionLabel(localInstanceId)}
      </button>
      {localRequiresToken && <label className="cm-instance-local-token">本机访问令牌
        <input autoComplete="off" type="password" className={field} value={localToken}
          disabled={locked} onChange={(event) => setLocalToken(event.target.value)} />
      </label>}
    </div>
    {instances.map((instance) => <div key={instance.id} className="cm-instance-card">
      <Server size={18} aria-hidden />
      <div className="cm-instance-details">
        <strong>{instance.name}{activeId === instance.id && <small className="cm-instance-active">已连接</small>}</strong>
        <small title={instance.baseUrl}>{instance.baseUrl}</small>
      </div>
      <div className="cm-instance-actions">
        <button type="button" className={secondary} disabled={locked}
          onClick={() => onConnect(instance.id)}>{connectionLabel(instance.id)}</button>
        <button type="button" className={secondary} disabled={locked}
          onClick={() => edit(instance)} aria-label={`编辑 ${instance.name}`}>编辑</button>
        <button type="button" className={secondary} disabled={locked}
          onClick={() => remove(instance.id)} aria-label={`移除 ${instance.name}`}>移除</button>
      </div>
    </div>)}
    {editing && <form onSubmit={save} className="cm-connection-form">
      <h3>{instances.some(({ id }) => id === editing.id) ? '编辑远端实例' : '添加远端实例'}</h3>
      <label>实例名称<input className={field} value={editing.name} required maxLength={60} disabled={locked}
        onChange={(event) => setEditing({ ...editing, name: event.target.value })} /></label>
      <label>服务地址<input className={field} type="url" value={editing.baseUrl} required
        placeholder={localDefaultAddress} disabled={locked}
        onChange={(event) => setEditing({ ...editing, baseUrl: event.target.value })} /></label>
      <label>访问令牌（可选）<input className={field} type="password" value={token} autoComplete="off"
        disabled={locked} onChange={(event) => setToken(event.target.value)} /></label>
      <small>令牌仅在本次应用运行期间使用。</small>
      <div className="cm-instance-actions">
        <button type="submit" className={primary} disabled={locked}>保存实例</button>
        <button type="button" className={secondary} disabled={locked}
          onClick={() => { setEditing(undefined); setToken(''); setError(''); }}>取消</button>
      </div>
    </form>}
    {error && <p role="alert" className="cm-error">{error}</p>}
  </section>;
}
