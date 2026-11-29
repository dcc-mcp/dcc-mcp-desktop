export interface DetectedDcc {
  id: string;
  app_name: string;
  version: string;
  protocol: string;
  installed: boolean;
  executable_path: string | null;
  detected_from: string[];
  bridge_installed: boolean;
  installer: string | null;
}
