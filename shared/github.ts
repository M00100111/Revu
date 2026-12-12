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

export interface GitHubApi extends GitHubAuthApi {
  remotes(projectId: string): Promise<GitHubRemote[] | null>;
  repository(fullName: string): Promise<GitHubRepositoryResult>;
  manageAccess(): Promise<void>;
  onConfigChanged(listener: (projectId: string) => void): () => void;
}

export function selectGitHubRemote(remotes: GitHubRemote[], preferred: string | null) {
  return remotes.find(remote => remote.fullName.toLowerCase() === preferred?.toLowerCase())
    ?? remotes.find(remote => remote.name === 'origin') ?? remotes[0];
}
