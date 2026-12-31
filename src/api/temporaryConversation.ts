import { invoke } from '@tauri-apps/api/core';
import { cuemeshClient } from './cuemeshClient';
import { usesManagedCueMeshOrigin } from '../platform/platformAdapter';

export interface TemporaryTarget {
  agent: string;
  model: string;
  label: string;
  origin: string;
  connection: number;
}

export type TemporaryFault = 'unavailable' | 'isolation' | 'expired' | 'busy' | 'model' | 'delivery';
export const temporaryLifetime = 15 * 60 * 1000;
export const temporaryMaxTurns = 32;

export class TemporarySessionError extends Error {
  constructor(readonly code: TemporaryFault) {
    super(code);
  }
}

export function temporaryFault(error: unknown): TemporaryFault {
  if (error instanceof TemporarySessionError) return error.code;
  switch (error) {
    case 'isolation': case 'expired': case 'busy': case 'model': case 'delivery': return error;
    case 'timeout': return 'delivery';
    default: return 'unavailable';
  }
}

type LocalEndpoint = Pick<TemporaryTarget, 'connection' | 'origin'>;

function matches(target: LocalEndpoint) {
  return target.connection === cuemeshClient.getConnectionRevision() &&
    target.origin === cuemeshClient.getBaseUrl() && usesManagedCueMeshOrigin(target.origin) &&
    Object.keys(cuemeshClient.getAuthHeaders()).length === 0;
}

/** Enrollment only controls visibility. The room must still prove isolation before any input. */
export async function temporaryAgentEnrolled(target: LocalEndpoint & { agent: string }): Promise<boolean> {
  try {
    if (!matches(target)) return false;
    const receipt = await invoke<Record<string, unknown>>('temporary_chat', {
      origin: target.origin, request: { action: 'available', agent: target.agent },
    });
    return matches(target) && receipt?.action === 'available' &&
      receipt.agent === target.agent && receipt.enrolled === true;
  } catch {
    return false;
  }
}

/** Never pass a normal session ID, transcript, credentials or a template to this transport. */
export class TemporaryChat {
  private readonly key = crypto.randomUUID();
  private next = 1;
  private phase: 'idle' | 'opening' | 'ready' | 'sending' | 'closed' = 'idle';

  constructor(private readonly target: TemporaryTarget) {}

  private call(action: string, fields: Record<string, unknown> = {}) {
    return invoke<Record<string, unknown>>('temporary_chat', {
      origin: this.target.origin,
      request: { action, key: this.key, ...fields },
    });
  }

  async open(): Promise<void> {
    if (this.phase !== 'idle' || !matches(this.target)) throw new TemporarySessionError('unavailable');
    this.phase = 'opening';
    const { agent, model } = this.target;
    try {
      const receipt = await this.call('open', { agent, model });
      if (!this.accepts('opening')) throw new TemporarySessionError('expired');
      if (receipt?.action !== 'open' || receipt.agent !== agent || receipt.model !== model ||
          receipt.history !== false || receipt.memory !== false || receipt.tools !== false) throw new TemporarySessionError('isolation');
      this.phase = 'ready';
    } catch (error) {
      this.close();
      throw new TemporarySessionError(temporaryFault(error));
    }
  }

  private accepts(phase: string) {
    return this.phase === phase && matches(this.target);
  }

  async send(text: string): Promise<string> {
    if (this.phase === 'sending') throw new TemporarySessionError('busy');
    if (!this.accepts('ready') || this.next > temporaryMaxTurns) {
      this.close();
      throw new TemporarySessionError('expired');
    }
    if (!text.trim() || new TextEncoder().encode(text).length > 32768) throw new RangeError('invalid');
    this.phase = 'sending';
    const sequence = this.next++;
    try {
      const receipt = await this.call('send', { sequence, text });
      if (!this.accepts('sending')) throw new TemporarySessionError('expired');
      if (receipt?.action !== 'send' || receipt.sequence !== sequence || typeof receipt.text !== 'string' ||
          !receipt.text.trim() || receipt.text.length > 262144) throw new TemporarySessionError('delivery');
      this.phase = 'ready';
      return receipt.text;
    } catch (error) {
      this.close();
      const reason = temporaryFault(error);
      throw new TemporarySessionError(reason === 'expired' || reason === 'isolation' ? reason : 'delivery');
    }
  }

  close() {
    if (this.phase === 'closed') return;
    const started = this.phase !== 'idle';
    this.phase = 'closed';
    if (started) void this.call('close').catch(() => undefined);
  }
}
