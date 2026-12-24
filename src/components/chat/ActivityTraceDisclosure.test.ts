import { describe, expect, it } from 'vitest';
import type { ExecutionStep } from '../../types/workbench';
import { projectActivityTraceContent } from './ActivityTraceDisclosure';

const step = (id: string, text: string, status: ExecutionStep['status'] = 'done'): ExecutionStep => ({
  id,
  status,
  text,
});

describe('activity trace projection', () => {
  it('has no expandable body for internal-only activity that the disclosure filters out', () => {
    const trace = projectActivityTraceContent(
      'Runtime confirmed: internal bookkeeping only',
      [
        step('step_cuemesh_1', 'CueMesh run opened'),
        step('step_mem_layers', '5-Layer Personal Context snapshot'),
        step('external', 'CueMesh Run started'),
      ],
      'minimal',
    );

    expect(trace.visibleSteps).toEqual([]);
    expect(trace.thoughtSegments).toEqual([]);
    expect(trace.hasExpandableBody).toBe(false);
  });

  it('keeps actual tool steps and reasoning notes available to the disclosure', () => {
    const trace = projectActivityTraceContent(
      'Checked the export settings.\n\nVerified the output path.',
      [step('tool-1', 'Read mesh attributes'), step('step_cuemesh_2', 'internal wrapper')],
      'expanded',
    );

    expect(trace.visibleSteps.map((row) => row.id)).toEqual(['tool-1']);
    expect(trace.thoughtSegments).toHaveLength(2);
    expect(trace.allowNotes).toBe(true);
    expect(trace.hasExpandableBody).toBe(true);
  });

  it('does not treat reasoning notes as visible trace content in steps-only mode', () => {
    const trace = projectActivityTraceContent('Private reasoning text', [], 'steps_only');

    expect(trace.allowNotes).toBe(false);
    expect(trace.hasExpandableBody).toBe(false);
  });
});
