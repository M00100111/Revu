import type {GitHubAuthApi} from './githubAuth';
import type {GitHubChangesApi} from './githubChanges';
import type {PullCommitPage, PullFilter, PullRequestPage} from './githubPullRequests';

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
export interface GitHubPushTarget extends GitHubBranch { remote: string }
export interface GitHubPush {
  id: string;
  branch: string;
  sha: string;
  pushedAt: string;
}
export const githubPushWindow = 30 * 60_000;
export interface GitHubCommit {
  sha: string;
  firstParent?: string;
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
export const githubHistoryBatchSize = 20;
export const githubRefreshInterval = 5 * 60_000;
export type GitHubEntryCommit = Pick<GitHubCommit, 'message' | 'date'>;
export type GitHubCodeError = 'inaccessible' | 'offline' | 'limited' | 'binary' | 'large' | 'encoding' | 'truncated';
export type GitHubCodeResult<T> = {data: T} | {error: GitHubCodeError};

export interface GitHubApi extends GitHubAuthApi, GitHubChangesApi {
  remotes(projectId: string): Promise<GitHubRemote[] | null>;
  repository(fullName: string): Promise<GitHubRepositoryResult>;
  openPullCount(fullName: string): Promise<GitHubCodeResult<number>>;
  recentPushes(fullName: string, defaultBranch: string, branches: GitHubBranch[]): Promise<GitHubCodeResult<GitHubPush[]>>;
  afterPush(projectId: string, targets: GitHubPushTarget[], suggestSince?: number): Promise<{key: string; url: string} | undefined>;
  pullRequests(fullName: string, filter: PullFilter, after?: string): Promise<GitHubCodeResult<PullRequestPage>>;
  pullCommits(fullName: string, number: number, after?: string): Promise<GitHubCodeResult<PullCommitPage>>;
  branches(fullName: string): Promise<GitHubCodeResult<GitHubBranch[]>>;
  directory(fullName: string, sha: string, path: string): Promise<GitHubCodeResult<GitHubDirectory>>;
  entryCommits(fullName: string, sha: string, paths: string[]): Promise<GitHubCodeResult<(GitHubEntryCommit | null)[]>>;
  blob(fullName: string, sha: string): Promise<GitHubCodeResult<string>>;
  manageAccess(repo?: string): Promise<void>;
  onConfigChanged(listener: (projectId: string) => void): () => void;
  onPushRefresh(listener: (fullName: string) => void): () => void;
}

export function selectGitHubRemote(remotes: GitHubRemote[], preferred: string | null) {
  return remotes.find(remote => remote.fullName.toLowerCase() === preferred?.toLowerCase())
    ?? remotes.find(remote => remote.name === 'origin') ?? remotes[0];
}

export function sortGitHubBranches(branches: GitHubBranch[], defaultBranch: string) {
  const collator = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});
  return [...branches].sort((a, b) =>
    Number(b.name === defaultBranch) - Number(a.name === defaultBranch) || collator.compare(a.name, b.name));
}

export function githubTreeUrl(repository: Pick<GitHubRepository, 'htmlUrl' | 'defaultBranch'>, branch: string | undefined, path: string) {
  if (!branch || (branch === repository.defaultBranch && !path)) return repository.htmlUrl;
  const parts = path ? [branch, path] : [branch];
  return repository.htmlUrl + '/tree/' + parts.flatMap(part => part.split('/')).map(encodeURIComponent).join('/');
}

export function githubCompareUrl(repository: Pick<GitHubRepository, 'htmlUrl' | 'defaultBranch'>, branch: string) {
  const encodeRef = (ref: string) => ref.split('/').map(encodeURIComponent).join('/');
  return repository.htmlUrl + '/compare/' + encodeRef(repository.defaultBranch) + '...' + encodeRef(branch) + '?expand=1';
}
