import type {GitHubAuthApi} from './githubAuth';

export interface GitHubRemote {
  name: string;
  fullName: string;
}

export interface GitHubRepository {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  visibility: 'public' | 'private' | 'internal';
  defaultBranch: string;
  htmlUrl: string;
}

export type GitHubRepositoryResult =
  | {status: 'ready'; repository: GitHubRepository}
  | {status: 'inaccessible' | 'offline' | 'limited'};

export interface GitHubBranch { name: string; sha: string }
export interface GitHubCommit {
  sha: string;
  author: string;
  avatar?: string;
  message: string;
  date: string;
}
export interface GitHubEntry {
  path: string;
  type: 'tree' | 'blob' | 'commit';
  sha: string;
  size?: number;
}
export interface GitHubDirectory {
  path: string;
  entries: GitHubEntry[];
  commit: GitHubCommit | null;
}
export interface GitHubFile {
  repository: string;
  branch: string;
  path: string;
  sha: string;
  text: string;
}
export const githubPreviewLimit = 2 * 1024 * 1024;
export type GitHubCodeError = 'inaccessible' | 'offline' | 'limited' | 'binary' | 'large' | 'encoding' | 'truncated';
export type GitHubCodeResult<T> = {data: T} | {error: GitHubCodeError};

export interface GitHubApi extends GitHubAuthApi {
  remotes(projectId: string): Promise<GitHubRemote[] | null>;
  repository(fullName: string): Promise<GitHubRepositoryResult>;
  branches(fullName: string): Promise<GitHubCodeResult<GitHubBranch[]>>;
  directory(fullName: string, sha: string, path: string): Promise<GitHubCodeResult<GitHubDirectory>>;
  latestCommit(fullName: string, sha: string, path: string): Promise<GitHubCodeResult<GitHubCommit | null>>;
  blob(fullName: string, sha: string): Promise<GitHubCodeResult<string>>;
  manageAccess(): Promise<void>;
  onConfigChanged(listener: (projectId: string) => void): () => void;
}

export function selectGitHubRemote(remotes: GitHubRemote[], preferred: string | null) {
  return remotes.find(remote => remote.fullName.toLowerCase() === preferred?.toLowerCase())
    ?? remotes.find(remote => remote.name === 'origin') ?? remotes[0];
}
