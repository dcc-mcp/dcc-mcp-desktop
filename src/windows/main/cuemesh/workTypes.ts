export type WorkRole = 'owner' | 'viewer' | 'operator' | 'reviewer';
export interface WorkIdentity { actor_id: string; role: WorkRole; label?: string; workspace_id?: string }
export interface Workspace { id: string; name: string }
export interface WorkItem {
  id: string; title: string; description: string; status: string; revision: number;
  external_source?: string | null; external_id?: string | null; session_id?: string | null;
  assignee?: string | null;
}
export interface WorkArtifact {
  artifact_id: string; name: string; version: number; sha256: string; size: number;
  review?: { actor_id: string; decision: string; note: string } | null;
}
export interface WorkGrant { id: string; label: string; role: WorkRole; kind: string; paired: boolean; revoked: boolean }
export interface Trigger { id: string; source: string; event_type: string; bot_id?: string | null; enabled: boolean }
export interface Delivery { event_id: string; item_id: string; run_id?: string | null }
type Space = { workspace: string };
type Item = Space & { item: string };
type File = Item & { artifact: string };
type Version = File & { version: string };
export type WorkRequest = { kind: 'work' } & (
  | { operation: 'me' | 'workspaces' }
  | { operation: 'pair'; code: string }
  | (Space & { operation: 'save_workspace'; name: string })
  | (Space & { operation: 'items'; after?: string })
  | (Space & { operation: 'deliveries'; after?: string; id: string })
  | (Space & { operation: 'create_item' | 'invite' | 'create_trigger'; data: Record<string, unknown> })
  | (Space & { operation: 'grants' | 'triggers' })
  | (Space & { operation: 'revoke' | 'disable_trigger'; id: string })
  | (Item & { operation: 'edit_item' | 'upload_artifact'; data: Record<string, unknown> })
  | (Item & { operation: 'item_view'; view: 'runs' | 'events' | 'session' | 'artifacts' })
  | (Item & { operation: 'start_work'; bot_id: string; key: string })
  | (File & { operation: 'append_artifact'; data: Record<string, unknown> })
  | (Version & { operation: 'download_artifact' })
  | (Version & { operation: 'review_artifact'; data: Record<string, unknown> })
);
