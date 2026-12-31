import { invoke } from '@tauri-apps/api/core';
import { DownloadsIcon } from '@auroraview/icons/ui';
import { useState, type FormEvent } from 'react';
import { errorMessage, field, primary, secondary } from './client';
import { validSkillDraft, type SkillDraft } from './chatRequests';

export default function SkillReview({ draft, onBack }: { draft: SkillDraft; onBack: () => void }) {
  const [fields, setFields] = useState(draft);
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || output || !validSkillDraft(fields)) return;
    setSaving(true);
    setError('');
    try {
      setOutput(await invoke<string>('export_agent_skill', { draft: fields }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return <form className="cm-skill-review" onSubmit={(event) => void save(event)}>
    <header className="cm-page-title">
      <div><h2>审阅 Skill</h2><p>导出为本机下载目录中的 Skill 文件夹。</p></div>
      <button type="button" className={secondary} onClick={onBack}>返回对话</button>
    </header>
    <fieldset disabled={saving || !!output} className="cm-skill-fields">
      <label>名称<input className={field} value={fields.name} maxLength={64} placeholder="例如 maya-scene-check"
        onChange={({ target }) => setFields({ ...fields, name: target.value })} required /></label>
      <label>适用场景<textarea className={field} value={fields.description} rows={2} maxLength={1024}
        onChange={({ target }) => setFields({ ...fields, description: target.value })} required /></label>
      <label>执行步骤<textarea className={`${field} cm-skill-markdown`} value={fields.instructions}
        rows={12} spellCheck={false} onChange={({ target }) => setFields({ ...fields, instructions: target.value })} required /></label>
    </fieldset>
    {!validSkillDraft(fields) && <p className="cm-muted">名称使用小写字母、数字和单个连字符，并填写适用场景和执行步骤。</p>}
    {error && <p className="cm-error" role="alert">{error}</p>}
    {output && <p className="cm-export-result" role="status">已导出 <code>{output}</code></p>}
    <button type="submit" className={`${primary} cm-export-button`} disabled={saving || !!output || !validSkillDraft(fields)}>
      <DownloadsIcon decorative size={15} />{saving ? '正在导出…' : '导出 SKILL.md'}
    </button>
  </form>;
}
