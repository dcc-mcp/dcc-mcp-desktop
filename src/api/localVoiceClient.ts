/**
 * Frontend client for managed local voice runtime installation, status, bridge control,
 * and 16kHz PCM WAV recording/transcription (#98, #99).
 */

import { applyDccVoiceGlossary, loadCustomGlossaryTerms } from '../lib/voiceGlossary';

export interface LocalVoiceModelSummary {
  id: string;
  file: string;
  sizeBytes: number;
  installed: boolean;
  path?: string | null;
}

export interface LocalVoiceBridgeStatus {
  running: boolean;
  ready: boolean;
  state: string;
  endpoint?: string | null;
  variant?: string | null;
  avx2FallbackUsed: boolean;
  lastError?: string | null;
}

export interface LocalVoiceStatusSnapshot {
  supported: boolean;
  target: string;
  runtimeId: string;
  runtimeVersion: string;
  runtimeSizeBytes: number;
  installed: boolean;
  runtimePath?: string | null;
  variant?: string | null;
  enabled: boolean;
  selectedModel?: string | null;
  models: LocalVoiceModelSummary[];
  bridge: LocalVoiceBridgeStatus;
}

export interface InstallVoiceRuntimeReport {
  runtime_path: string;
  runtime_version: string;
  variant: string;
  target: string;
  model:
    | { status: 'not_requested' }
    | { status: 'installed'; model_id: string; path: string }
    | { status: 'failed'; model_id: string; error: string };
}

export interface BridgeTranscribeResponse {
  text: string;
  variant: string;
  filteredSilence: boolean;
  elapsedMs: number;
}

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__)
  );
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error('Local voice runtime commands require the Desktop Tauri shell.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export async function getLocalVoiceStatus(): Promise<LocalVoiceStatusSnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invokeTauri<LocalVoiceStatusSnapshot>('get_local_voice_status');
  } catch {
    return null;
  }
}

export async function installLocalVoiceRuntime(options: {
  variantId?: string;
  modelId?: string;
}): Promise<InstallVoiceRuntimeReport> {
  return invokeTauri<InstallVoiceRuntimeReport>('install_local_voice_runtime', {
    variantId: options.variantId ?? null,
    installModel: options.modelId ?? null,
  });
}

export async function setLocalVoiceEnabled(
  enabled: boolean,
  modelId?: string,
): Promise<LocalVoiceStatusSnapshot> {
  return invokeTauri<LocalVoiceStatusSnapshot>('set_local_voice_enabled', {
    enabled,
    modelId: modelId ?? null,
  });
}

export async function removeLocalVoiceRuntime(): Promise<LocalVoiceStatusSnapshot> {
  return invokeTauri<LocalVoiceStatusSnapshot>('remove_local_voice_runtime');
}

/**
 * Downsample arbitrary float32 PCM samples to 16kHz mono 16-bit PCM WAV bytes.
 */
export function encodeMonoPcm16Wav(samples: Float32Array, sourceRate: number, targetRate = 16000): Uint8Array {
  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const resampled = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const srcIdx = Math.min(samples.length - 1, Math.floor(i * ratio));
    resampled[i] = samples[srcIdx] ?? 0;
  }

  const dataBytes = outLength * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeStr = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < outLength; i += 1) {
    const clamped = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(offset, Math.round(clamped * 32767), true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Transcribe a recorded Blob via the local voice bridge and apply offline DCC glossary
 * post-processing before returning the final transcript.
 */
export async function transcribeBlobViaLocalVoice(
  blob: Blob,
  language?: string,
): Promise<{ text: string; provider: 'local-whisper'; filteredSilence: boolean }> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('AudioContext is unavailable for local PCM WAV conversion');
  }
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channelData = decoded.getChannelData(0);
    const wavBytes = encodeMonoPcm16Wav(channelData, decoded.sampleRate, 16000);
    const response = await invokeTauri<BridgeTranscribeResponse>('transcribe_local_voice', {
      audioBase64: uint8ToBase64(wavBytes),
      language: language ?? null,
    });
    if (!response.text.trim()) {
      return { text: '', provider: 'local-whisper', filteredSilence: true };
    }
    const postProcessed = applyDccVoiceGlossary(response.text, loadCustomGlossaryTerms());
    return {
      text: postProcessed.text,
      provider: 'local-whisper',
      filteredSilence: response.filteredSilence,
    };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/**
 * Check whether local voice dictation is installed, enabled, and healthy enough to use.
 */
export async function isLocalVoiceReady(): Promise<boolean> {
  const status = await getLocalVoiceStatus();
  return Boolean(status && status.installed && status.enabled && (status.bridge.ready || status.bridge.state !== 'error'));
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
