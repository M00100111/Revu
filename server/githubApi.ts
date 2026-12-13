import type {GitHubCodeError, GitHubRepositoryResult} from '../shared/github';
import type {AccessRestriction} from '../shared/githubChanges';
import type {GitHubAuth} from './githubAuth';
import {isGitHubRepositoryName} from './githubRepository';

export class RequestError extends Error {
  constructor(readonly code: GitHubCodeError, readonly detail?: string, readonly reason?: AccessRestriction) {
    super(detail || code);
  }
}

export function checkSha(value: string) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/i.test(value)) throw new Error('Invalid SHA');
  return value;
}

export function githubRequestError(response: Response) {
  if (response.status === 429 || (response.status === 403 &&
      (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))) return 'limited';
  if (response.status === 404 || response.status === 403) return 'inaccessible';
  if (!response.ok) return 'offline';
}

export async function getGitHubRepository(auth: Pick<GitHubAuth, 'get'>, fullName: string): Promise<GitHubRepositoryResult> {
  if (!isGitHubRepositoryName(fullName)) throw new Error('Invalid GitHub repository.');
  try {
    const response = await auth.get('/repos/' + fullName);
    const error = githubRequestError(response);
    if (error) return {status: error};
    const repo = await response.json();
    if (!Number.isSafeInteger(repo.id) || !isGitHubRepositoryName(repo.full_name) ||
        !['public', 'private', 'internal'].includes(repo.visibility) || typeof repo.default_branch !== 'string') {
      return {status: 'offline'};
    }
    const [owner, name] = repo.full_name.split('/');
    return {status: 'ready', repository: {
      id: repo.id, name, fullName: repo.full_name, owner, visibility: repo.visibility,
      defaultBranch: repo.default_branch, htmlUrl: 'https://github.com/' + repo.full_name
    }};
  } catch {
    return {status: 'offline'};
  }
}
