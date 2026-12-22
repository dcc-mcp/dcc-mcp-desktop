export type EmulatorDefaultDevice = 'last_used' | 'pixel_9_api35' | 'webview_mobile';

export interface EmulatorPrefs {
  enabled: boolean;
  sdkPath: string;
  defaultDevice: EmulatorDefaultDevice;
  cliSkillInstalled: boolean;
}

export const EMULATOR_STORAGE_KEY = 'dcc_buddy_emulator_prefs_v1';

export const DEFAULT_EMULATOR_PREFS: EmulatorPrefs = {
  enabled: true,
  sdkPath: '',
  defaultDevice: 'last_used',
  cliSkillInstalled: false,
};

export function normalizeEmulatorPrefs(raw?: Partial<EmulatorPrefs> | null): EmulatorPrefs {
  return {
    enabled: raw?.enabled !== false,
    sdkPath: typeof raw?.sdkPath === 'string' ? raw.sdkPath.trim() : '',
    defaultDevice:
      raw?.defaultDevice === 'pixel_9_api35' || raw?.defaultDevice === 'webview_mobile'
        ? raw.defaultDevice
        : 'last_used',
    cliSkillInstalled: Boolean(raw?.cliSkillInstalled),
  };
}

export function loadEmulatorPrefs(): EmulatorPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_EMULATOR_PREFS };
  try {
    const raw = window.localStorage.getItem(EMULATOR_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EMULATOR_PREFS };
    return normalizeEmulatorPrefs(JSON.parse(raw) as Partial<EmulatorPrefs>);
  } catch {
    return { ...DEFAULT_EMULATOR_PREFS };
  }
}

export function saveEmulatorPrefs(prefs: EmulatorPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      EMULATOR_STORAGE_KEY,
      JSON.stringify(normalizeEmulatorPrefs(prefs)),
    );
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function resolveEmulatorDeviceTarget(device: EmulatorDefaultDevice): {
  cliArg: string;
  label: string;
} {
  if (device === 'pixel_9_api35') {
    return { cliArg: '"Pixel 9 (API 35)"', label: 'Android Pixel 9 (API 35)' };
  }
  if (device === 'webview_mobile') {
    return { cliArg: '"webview-mobile"', label: 'Embedded Mobile WebView' };
  }
  return { cliArg: '--last-used', label: 'Last used device' };
}

export function buildEmulatorCliCommands(prefs: EmulatorPrefs): string[] {
  const normalized = normalizeEmulatorPrefs(prefs);
  const envPrefix = normalized.sdkPath
    ? `ANDROID_HOME=${JSON.stringify(normalized.sdkPath)} `
    : '';
  const target = resolveEmulatorDeviceTarget(normalized.defaultDevice);
  return [
    `${envPrefix}cuemesh emulator list --json`,
    `${envPrefix}cuemesh emulator attach ${target.cliArg} --json`,
    `${envPrefix}cuemesh emulator tap 0.5 0.7 --json`,
    `${envPrefix}cuemesh emulator type "hello" --json`,
  ];
}

export function buildEmulatorExecutionPrompt(basePrompt: string, prefs: EmulatorPrefs): string {
  const normalized = normalizeEmulatorPrefs(prefs);
  const target = resolveEmulatorDeviceTarget(normalized.defaultDevice);
  const contextLines = [`Target device: ${target.label} (${target.cliArg})`];
  if (normalized.sdkPath) {
    contextLines.push(`Android SDK path (ANDROID_HOME): ${normalized.sdkPath}`);
  }
  return `${basePrompt}\n\n[Mobile Emulator Preferences: ${contextLines.join(' | ')}]`;
}
