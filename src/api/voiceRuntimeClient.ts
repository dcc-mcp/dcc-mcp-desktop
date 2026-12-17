import { invoke } from '@tauri-apps/api/core';

/** A pinned member of an installable runtime archive. */
export interface VoiceRuntimeFile {
  member: string;
  name: string;
  sha256: string;
  size: number;
  primary: boolean;
  executable: boolean;
}

/** A pinned voice runtime variant: ordered sources with SHA-256 verification. */
export interface VoiceVariant {
  id: string;
  installable: boolean;
  asset: string;
  sha256: string;
  archiveSha256?: string;
  archiveMember?: string;
  archiveSize?: number;
  sources: string[];
  files?: VoiceRuntimeFile[];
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
  asset?: string;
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

/** Result of the optional model step; runtime install never rolls back on a failed model. */
export type VoiceModelInstallResult =
  | { status: 'not_requested' }
  | { status: 'installed'; model_id: string; path: string }
  | { status: 'failed'; model_id: string; error: string };

export interface InstallVoiceRuntimeReport {
  runtime_path: string;
  runtime_version: string;
  variant: string;
  target: string;
  model: VoiceModelInstallResult;
}

export const getVoiceRuntimeManifest = () =>
  invoke<VoiceRuntimeManifest>('get_voice_runtime_manifest');

/** Install the pinned local runtime (and optionally a model) for this platform. */
export const installLocalVoiceRuntime = (options: {
  variantId?: string;
  installModel?: string;
}) =>
  invoke<InstallVoiceRuntimeReport>('install_local_voice_runtime', {
    variantId: options.variantId ?? null,
    installModel: options.installModel ?? null,
  });
