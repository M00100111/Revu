import { formatGitCommand } from './gitPage';
import type { Chunk } from './types';
import type { GitOperation } from './gitIntegration';

export interface GitStatusFile {
  path: string;
  kind: 'A' | 'M' | 'D';
  untracked: boolean;
}

export interface GitStatus {
  head: string | null;
  staged: GitStatusFile[];
  working: GitStatusFile[];
  author: { name: string; email: string };
  conflicts: string[];
  operationInProgress: boolean;
  operation: GitOperation | null;
}

export type GitStatusAction =
  | { type: 'stage' | 'unstage' | 'discard' | 'remove' | 'ignore'; file: GitStatusFile }
  | { type: 'stageAll' | 'unstageAll' }
  | { type: 'resolve'; path:string }
  | { type: 'clear'; unstaged: boolean; staged: boolean; untracked: boolean }
  | { type: 'commit'; message: string };

export const gitCommitPageSize = 100;

export interface GitCommit {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  date: string;
}

export const chunkCommand = 'git update-index -z --index-info';
export interface GitStageChunkRequest { indexHash: string; diskHash: string; chunk: Chunk }
export interface GitStagedPreview { text: string; patch: string; reason?: string; chunks: Chunk[]; version: string; deleted: boolean }

export function statusCommands(action: GitStatusAction, status: GitStatus): string[][] {
  switch (action.type) {
    case 'stageAll': return [['add', '.']];
    case 'unstageAll': return [['reset']];
    case 'stage': return [['add', '--', action.file.path]];
    case 'resolve': return [['add', '--', action.path]];
    case 'unstage': return [['reset', '--', action.file.path]];
    case 'discard': return [['restore', '--', action.file.path]];
    case 'remove': return [action.file.untracked ? ['clean', '-f', '--', action.file.path] : ['rm', '--', action.file.path]];
    case 'ignore': return [];
    case 'commit': return [['commit', '-m', action.message]];
    case 'clear': {
      const commands: string[][] = [];
      if (action.staged && status.head) commands.push(['reset', '--hard', 'HEAD']);
      else if (action.unstaged && (status.head || status.working.some(file => !file.untracked))) commands.push(['restore', '.']);
      if (action.untracked) commands.push(['clean', '-fd']);
      return commands;
    }
    default: throw new Error('Unknown Status action.');
  }
}

export function statusCommandPreview(action: GitStatusAction, status: GitStatus) {
  return statusCommands(action, status).map(formatGitCommand).join(' && ');
}
