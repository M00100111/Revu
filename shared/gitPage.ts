import type { GitCommit, GitStagedPreview, GitStageChunkRequest, GitStatus, GitStatusAction } from './gitStatus';
import type { Chunk, Project } from './types';
import type { GitBranches, GitBranchAction } from './gitBranches';
import type { GitPushRequest, GitPushResult } from './gitPush';
import type { GitIntegrationAction, GitIntegrationResult } from './gitIntegration';
import type { GitStashAction, GitStashEntry, GitStashFile } from './gitStash';
import type { GitGraphPage, GitGraphQuery } from './gitGraph';
import type { GitCommitChanges, GitCommitFilePreview, GitFileSnapshot } from './gitCommitPreview';
import type { GitCommitAction } from './gitCommitActions';
import type { GitWorktree, GitWorktreeAction } from './gitWorktrees';
import type { GitWorktreeCreateRequest } from './gitWorktreeCreate';

export type GitCommandSource = 'manual' | 'auto';
export type GitCommandStatus = 'Running' | 'Succeeded' | 'Conflict' | 'Failed';

export interface GitExecutionTracking {
  executionId: string;
  executionItem?: string;
}

export interface GitCommandRecord extends Partial<GitExecutionTracking> {
  id: string;
  root: string;
  command: string;
  source: GitCommandSource;
  status: GitCommandStatus;
  startedAt: number;
  finishedAt: number | null;
  output: string;
  joinedExecutionIds?: string[];
  steps?: { command: string; status: GitCommandStatus | 'Not run'; output: string }[];
}

export interface GitRepositoryConfig {
  userName: string;
  email: string;
  remotes: { name: string; url: string }[];
}

export interface GitPageApi {
  beginWorktreeManager(projectId:string):Promise<string>;
  endWorktreeManager(managerId:string):Promise<void>;
  worktrees(managerId:string,currentProjectId:string|null):Promise<GitWorktree[]>;
  previewWorktreePrune(managerId:string):Promise<string>;
  chooseWorktreeDirectory(id:string,mode:'move'|'repair'|'create',initial:string):Promise<string|null>;
  validateWorktreeCreate(projectId:string,request:GitWorktreeCreateRequest):Promise<string|null>;
  createWorktree(projectId:string,request:GitWorktreeCreateRequest,open:boolean):Promise<GitWorktreeCreateResult>;
  validateWorktreePath(managerId:string,mode:'move'|'repair',source:string,destination:string):Promise<string|null>;
  openWorktree(managerId:string,path:string):Promise<Project>;
  openBranchWorktree(projectId:string,branch:string,path:string,onlyIfOpen:boolean):Promise<Project|null>;
  worktreeAction(managerId:string,action:GitWorktreeAction):Promise<WorktreeProjectChanges>;
  graph(projectId: string, query: GitGraphQuery): Promise<GitGraphPage>;
  commitChanges(projectId: string, sha: string, parentNumber: number): Promise<GitCommitChanges>;
  commitFilePreview(projectId: string, sha: string, parentNumber: number, path: string): Promise<GitCommitFilePreview>;
  commitAction(projectId: string, action: GitCommitAction, executionId?: string): Promise<GitIntegrationResult>;
  integration(projectId:string,action:GitIntegrationAction, executionId?: string):Promise<GitIntegrationResult>;
  stashes(projectId:string):Promise<GitStashEntry[]>;
  stashFiles(projectId:string,sha:string):Promise<GitStashFile[]>;
  stashDiff(projectId:string,sha:string,path:string):Promise<string>;
  stashFilePreview(projectId:string,sha:string,path:string):Promise<GitFileSnapshot>;
  stashAction(projectId:string,action:GitStashAction):Promise<'Succeeded'|'Conflict'>;
  branches(projectId: string): Promise<GitBranches>;
  branchAction(projectId: string, action: GitBranchAction): Promise<void>;
  pushBranches(projectId: string, rows: GitPushRequest[], executionId?: string): Promise<GitPushResult[]>;
  watchGitWorktree(projectId: string | null): Promise<void>;
  onGitWorktreeChanged(listener: (projectId: string) => void): () => void;
  status(projectId: string): Promise<GitStatus>;
  statusAction(projectId: string, action: GitStatusAction): Promise<{head: string | null}>;
  commits(projectId: string, skip?: number): Promise<GitCommit[]>;
  stagedPreview(projectId: string, path: string): Promise<GitStagedPreview>;
  stageChunk(projectId: string, path: string, request: GitStageChunkRequest): Promise<void>;
  unstageChunk(projectId: string, path: string, version: string, chunk: Chunk): Promise<void>;
  navigationProject(projectId: string): Promise<Project>;
  inspect(projectId: string): Promise<{ root: string | null }>;
  initialize(projectId: string): Promise<{ root: string | null }>;
  getConfig(projectId: string): Promise<GitRepositoryConfig>;
  saveConfig(projectId: string, original: GitRepositoryConfig, edited: GitRepositoryConfig): Promise<GitRepositoryConfig>;
  fetch(projectId: string, source: GitCommandSource, executionId?: string): Promise<GitCommandRecord>;
  history(projectId: string): Promise<GitCommandRecord[]>;
  latestManual(projectId: string): Promise<GitCommandRecord | null>;
  setHistoryLimit(limit: number): Promise<void>;
  onCommand(listener: (record: GitCommandRecord) => void): () => void;
}

export interface GitWorktreeCreateResult {
  path:string;
  project?:Project;
  openError?:string;
}

export interface WorktreeProjectChanges {
  closed:string[];
  restored:{previousId:string;project:Project}[];
  mainRoot?:string;
  error?:string;
}

export function concealGitCredentials(text: string) {
  return text.replace(/(https?:\/\/)[^\s/@]+@/gi, '$1***@');
}

// Paths are shown as entered, including single Windows directory separators.
function quotedPath(value: string) {
  return '"' + value.replaceAll('"', '\\"') + '"';
}

// Only the displayed command is quoted. Git always receives the original argument array.
export function formatGitArgument(args: readonly string[], index: number) {
  const [command, option] = args;
  const value = concealGitCredentials(args[index]);
  const last = args.length - 1;
  const worktree = command === 'worktree' && option === 'add';
  const checkout = command === 'checkout' && option === '-b';
  if (worktree && index === last - 1) return quotedPath(value);
  if ((worktree || checkout) && args[index - 1] === '-b') return JSON.stringify(value);
  if ((worktree || checkout) && index === last) {
    // History supplies full IDs. Switch always uses a local branch, even for a hex name.
    const switchMode = worktree && args.length === 4;
    return !switchMode && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(value) ? value : JSON.stringify(value);
  }
  if (command === 'branch' && option === '-m' && index >= 2) return JSON.stringify(value);
  if (command === 'config' && args[index - 1] === 'user.name') return JSON.stringify(value);
  if (command === 'stash' && index === last) {
    if (option === 'push' && args[index - 1] === '-m') return JSON.stringify(value);
    if (/^stash@\{\d+\}$/.test(value)) return value;
  }
  if (command === 'remote' && (option === 'add' || option === 'set-url') && index === 4) {
    return /\s/.test(value) ? quotedPath(value) : value;
  }
  const upstream = command === 'branch' && option?.startsWith('--set-upstream-to=');
  if (upstream || (command === 'push' && !args.includes('--delete'))) {
    // Keep non-ASCII branch text, including Chinese punctuation, readable.
    return /^(?:[\w./:@=+-]|[^\x00-\x7f\s])+$/.test(value) ? value : JSON.stringify(value);
  }
  return /^[\w./:@=+-]+$/.test(value) ? value : JSON.stringify(value);
}

export function formatGitCommand(args: string[]) {
  if (args[0] === 'commit' && args[1] === '-m' && args.length === 3) {
    return 'git commit -m "' + concealGitCredentials(args[2]).replace(/["\\]/g, '\\$&') + '"';
  }
  return 'git ' + args.map((_, index) => formatGitArgument(args, index)).join(' ');
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\r\n]/.test(value);
}

function remoteMap(config: GitRepositoryConfig) {
  if (!config || !validText(config.userName) || !validText(config.email) || !Array.isArray(config.remotes))
    throw new Error('Invalid Git settings.');
  const remotes = new Map<string, string>();
  for (const remote of config.remotes) {
    if (!remote || !validText(remote.name) || !validText(remote.url)) throw new Error('Invalid remote.');
    if (remotes.has(remote.name)) throw new Error('Remote names must be unique.');
    remotes.set(remote.name, remote.url);
  }
  return remotes;
}

// Compute the edits before executing them. Retrying a partly completed Save skips steps that already succeeded.
export function gitConfigCommands(original: GitRepositoryConfig, edited: GitRepositoryConfig, current: GitRepositoryConfig = original) {
  const before = remoteMap(original);
  const desired = remoteMap(edited);
  const actual = remoteMap(current);
  const commands: string[][] = [];
  function change<T>(old: T, next: T, now: T) {
    if (next === old || now === next) return false;
    if (now !== old) throw new Error('Git settings changed. Reopen settings to review the current values.');
    return true;
  }
  for (const [field, key] of [['userName', 'user.name'], ['email', 'user.email']] as const) {
    if (change(original[field], edited[field], current[field])) {
      commands.push(edited[field] ? ['config', '--local', key, edited[field]] : ['config', '--local', '--unset-all', key]);
    }
  }
  for (const [name, url] of desired) {
    if (!before.has(name) && (!name.trim() || !url.trim())) continue;
    if (!change(before.get(name), url, actual.get(name))) continue;
    if (!url.trim()) throw new Error('Enter a URL for the remote.');
    commands.push(['remote', before.has(name) ? 'set-url' : 'add', '--', name, url]);
  }
  for (const [name, url] of before) {
    if (!desired.has(name) && change(url, undefined, actual.get(name))) commands.push(['remote', 'remove', '--', name]);
  }
  return commands;
}
