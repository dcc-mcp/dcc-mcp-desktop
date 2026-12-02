import { useEffect, useState } from 'react';
import { errorMessage, read, type Connection, type RunOptionsCatalog, type SubagentAssignmentOptions } from './client';

const effortNames: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };

export default function HandoffControls({ connection, agentId, supported, disabled, pending, label, title, frozenOptions, onAssign }: {
  connection: Connection;
  agentId: string;
  supported: boolean;
  disabled: boolean;
  pending: boolean;
  frozenOptions?: SubagentAssignmentOptions | null;
  label: string;
  title?: string;
  onAssign: (options?: SubagentAssignmentOptions) => void;
}) {
  const [catalog, setCatalog] = useState<RunOptionsCatalog>();
  const [options, setOptions] = useState<SubagentAssignmentOptions>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const frozen = frozenOptions !== undefined;
  const frozenModel = frozenOptions?.model;
  const frozenEffort = frozenOptions?.effort;

  useEffect(() => {
    let active = true;
    setCatalog(undefined);
    setOptions(frozen ? { ...frozenOptions } : {});
    setError('');
    setLoading(!frozen && supported);
    if (!frozen && supported) {
      void read<RunOptionsCatalog>(connection, { kind: 'options', id: agentId }).then((value) => {
        if (!active) return;
        if (!Array.isArray(value.models) || !Array.isArray(value.efforts)) throw new Error('Invalid model options');
        setCatalog(value);
      }).catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      }).finally(() => { if (active) setLoading(false); });
    }
    return () => { active = false; };
  }, [connection, agentId, supported, frozen, frozenModel, frozenEffort]);

  const models = catalog?.models ?? [];
  const efforts = catalog?.efforts ?? [];
  const modelChoices = frozenModel && !models.includes(frozenModel) ? [frozenModel, ...models] : models;
  const effortChoices = frozenEffort && !efforts.includes(frozenEffort) ? [frozenEffort, ...efforts] : efforts;

  return <>
    {supported && <div className="cm-handoff-options" aria-label="子 Agent 首轮选项">
      {loading && <span role="status">正在读取子 Agent 模型选项…</span>}
      {(catalog || frozen) && <>
        {(modelChoices.length > 0 || frozen) && <label>模型 <select aria-label="子 Agent 模型" disabled={disabled || pending || frozen}
          value={frozen ? frozenModel ?? '' : options.model ?? ''} onChange={(event) => {
            if (!frozen) setOptions((previous) => ({ ...previous, model: event.currentTarget.value || undefined }));
          }}>
          <option value="">默认</option>
          {modelChoices.map((model) => <option key={model} value={model}>{catalog?.model_labels?.[model] || model}</option>)}
        </select></label>}
        {(effortChoices.length > 0 || frozen) && <label>思考强度 <select aria-label="子 Agent 思考强度" disabled={disabled || pending || frozen}
          value={frozen ? frozenEffort ?? '' : options.effort ?? ''} onChange={(event) => {
            if (!frozen) setOptions((previous) => ({ ...previous, effort: event.currentTarget.value || undefined }));
          }}>
          <option value="">默认</option>
          {effortChoices.map((effort) => <option key={effort} value={effort}>{effortNames[effort] || effort}</option>)}
        </select></label>}
      </>}
      {!frozen && error && <span role="status">模型选项读取失败，将使用默认设置：{error}</span>}
    </div>}
    <button type="button" className="cm-primary" disabled={disabled || pending || loading} title={title}
      onClick={() => {
        const selected = frozen ? { model: frozenModel, effort: frozenEffort } : options;
        onAssign(selected.model || selected.effort ? {
          ...(selected.model ? { model: selected.model } : {}),
          ...(selected.effort ? { effort: selected.effort } : {}),
        } : undefined);
      }}>{label}</button>
  </>;
}
