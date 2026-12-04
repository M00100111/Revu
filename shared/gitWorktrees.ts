export interface GitWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  main: boolean;
  current: boolean;
  bare: boolean;
  accessible: boolean;
  locked: boolean;
  lockReason: string;
  prunable: boolean;
  pruneReason: string;
}

export type GitWorktreeAction =
  | { type: 'move' | 'repair'; path: string; destination: string }
  | { type: 'remove'; path: string; force: boolean }
  | { type: 'lock'; path: string; reason: string }
  | { type: 'unlock'; path: string }
  | { type: 'prune'; preview: string };
