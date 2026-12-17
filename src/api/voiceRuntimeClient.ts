import { invoke } from '@tauri-apps/api/core';

/** A pinned voice-runtime variant: ordered sources with SHA-256 verification. */
export interface VoiceVariant {
  id: string;
  installable: boolean;
  asset: string;
  sha256: string;
  archiveSha256?: string;
  archiveMember?: string;
  sources: string[];
  notes?: string;
}

export interface VoiceTarget {
  os: string;
  arch: string;
  supported: boolean;
  variants: VoiceVariant[];
}

export interface VoiceModel {
  id: string;
  file: string;
  sha256: string;
  sources: string[];
  size?: number;
  language?: string;
  notes?: string;
}

export interface VoiceRuntimeManifest {
  schemaVersion: number;
  runtime: {
    id: string;
    version: string;
    upstream: string;
    license: string;
  };
  targets: Record<string, VoiceTarget>;
  models: VoiceModel[];
}

export const getVoiceRuntimeManifest = () =>
  invoke<VoiceRuntimeManifest>('get_voice_runtime_manifest');

/** Install the pinned local runtime (and optionally a model) for this platform. */
export const installLocalVoiceRuntime = (options: {
  variantId?: string;
  installModel?: string;
}) =>
  invoke<string>('install_local_voice_runtime', {
    variantId: options.variantId ?? null,
    installModel: options.installModel ?? null,
  });
