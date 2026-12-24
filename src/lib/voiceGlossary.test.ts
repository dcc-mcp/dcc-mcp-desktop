import { describe, expect, it, vi } from 'vitest';
import { applyDccVoiceGlossary } from './voiceGlossary';

describe('offline DCC voice glossary post-processing (#99)', () => {
  it('normalizes built-in DCC and pipeline terms in English without network calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const out = applyDccVoiceGlossary(
      'Check queue mesh and pole vector constraint on the u s d stage in who deeny',
    );
    expect(out.text).toBe(
      'Check CueMesh and poleVectorConstraint on the USD Stage in Houdini',
    );
    expect(out.replacements.length).toBeGreaterThanOrEqual(4);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('normalizes mixed Chinese and English DCC transcripts cleanly', () => {
    const out = applyDccVoiceGlossary(
      '帮我检查一下玛雅和胡迪尼里面的极向量约束，顺便用阿诺德渲染三d max资产',
    );
    expect(out.text).toBe(
      '帮我检查一下Maya和Houdini里面的poleVectorConstraint，顺便用Arnold渲染3ds Max资产',
    );
  });

  it('applies user-added custom glossary terms with exact and close typo normalization', () => {
    const out = applyDccVoiceGlossary(
      '请把 rigcontrolnode 挂载到 mycustomshadr 上并导出 alembic',
      ['RigControlNode', 'MyCustomShader'],
    );
    expect(out.text).toBe('请把 RigControlNode 挂载到 MyCustomShader 上并导出 Alembic');
  });

  it('corrects close single-token typos without mangling unrelated or inflected English words', () => {
    const out = applyDccVoiceGlossary('Open Blendr and inspect KineFXX with regular English words');
    expect(out.text).toBe('Open Blender and inspect KineFX with regular English words');

    const ordinary = applyDccVoiceGlossary('Use a blended material on the mesh');
    expect(ordinary.text).toBe('Use a blended material on the mesh');
    expect(ordinary.replacements).toEqual([]);
  });

  it('returns empty string cleanly for blank input', () => {
    expect(applyDccVoiceGlossary('   ')).toEqual({ text: '', replacements: [] });
  });
});
