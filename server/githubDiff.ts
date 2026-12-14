import type {ChangedFile, ChangeFiles, FileComparison, PullDiffFile, PullDiffRequest} from '../shared/githubChanges';
import {checkSha, RequestError} from './githubApi';
import {isGitHubRepositoryName} from './githubRepository';

type PullScope = {kind: 'pull'; number: number; head: string; base: string};
type Scope = FileComparison | PullScope;
interface Patch {
  file: ChangedFile;
  sha: string;
  patch?: string;
  additions?: number;
  deletions?: number;
}
interface Page {
  items: Patch[];
  more: boolean;
  fork?: string;
}
interface RestFile {
  filename: string;
  previous_filename?: string;
  status: string;
  sha: string;
  patch?: string;
  additions?: number;
  deletions?: number;
}

export function changeStatus(value: string): ChangedFile['status'] {
  switch (value.toUpperCase()) {
    case 'ADDED': return 'ADDED';
    case 'REMOVED':
    case 'DELETED': return 'DELETED';
    case 'COPIED': return 'COPIED';
    case 'RENAMED': return 'RENAMED';
    case 'CHANGED': return 'CHANGED';
    case 'UNCHANGED': return 'UNCHANGED';
    default: return 'MODIFIED';
  }
}

function patch(row: RestFile): Patch {
  if (typeof row.filename !== 'string' || !row.filename) throw new Error('Invalid file.');
  const file: ChangedFile = {path: row.filename, status: changeStatus(row.status)};
  if (typeof row.previous_filename === 'string') file.previousPath = row.previous_filename;
  return {
    file, sha: row.sha, patch: typeof row.patch === 'string' ? row.patch : undefined,
    additions: row.additions, deletions: row.deletions
  };
}

function pullPath(number: number) {
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Invalid pull request.');
  return '/pulls/' + number;
}

function pagePath(scope: Scope, page: number) {
  if (scope.kind === 'compare') {
    // Compare paginates commits, but only page one contains files (at most 300).
    return '/compare/' + checkSha(scope.base) + '...' + checkSha(scope.head) + '?per_page=1';
  }
  const suffix = '?per_page=100&page=' + page;
  if (scope.kind === 'commit') return '/commits/' + checkSha(scope.sha) + suffix;
  if (scope.kind !== 'pull') throw new Error('Invalid comparison.');
  return pullPath(scope.number) + '/files' + suffix;
}

export class GitHubDiffs {
  // Only the GitHub patch and blob ID stay in the main process. The renderer gets
  // one patch at a time. Share each page between tree reads and concurrent tabs.
  private pages = new Map<string, Promise<Page>>();

  constructor(
    private get: (repo: string, path: string) => Promise<Response>,
    private blob: (repo: string, sha: string) => Promise<string>
  ) {}

  private async load(repo: string, path: string, scope: Scope): Promise<Page> {
    const response = await this.get(repo, path);
    const data = await response.json();
    const rows: RestFile[] = scope.kind === 'pull' ? data : data.files;
    let fork: string | undefined;
    if (scope.kind === 'pull') {
      // /pulls/:number/files has no ref parameter. Only cache a page for the
      // requested snapshot after confirming both refs are still current.
      const pull = await (await this.get(repo, pullPath(scope.number))).json();
      if (pull.head?.sha !== scope.head || pull.base?.sha !== scope.base) {
        throw new RequestError('offline', 'The pull request changed. Refresh and try again.');
      }
      if (isGitHubRepositoryName(pull.head.repo?.full_name)) fork = pull.head.repo.full_name;
    }
    const more = scope.kind !== 'compare' && !!response.headers.get('link')?.includes('rel="next"');
    return {items: rows.map(patch), more, fork};
  }

  private page(repo: string, scope: Scope, page: number) {
    const path = pagePath(scope, page);
    const key = repo + path + (scope.kind === 'pull' ? ':' + checkSha(scope.base) + ':' + checkSha(scope.head) : '');
    const existing = this.pages.get(key);
    if (existing) return existing;
    const request = this.load(repo, path, scope).catch(error => {
      if (this.pages.get(key) === request) this.pages.delete(key);
      throw error;
    });
    if (this.pages.size >= 32) this.pages.delete(this.pages.keys().next().value!);
    this.pages.set(key, request);
    return request;
  }

  async list(repo: string, scope: Scope, remaining?: Set<string>): Promise<ChangeFiles> {
    const files: ChangedFile[] = [];
    for (let page = 1; page <= 30; page++) {
      const {items, more} = await this.page(repo, scope, page);
      for (const {file} of items) {
        if (!remaining || remaining.delete(file.path)) files.push(file);
      }
      if (remaining?.size === 0 || !more) break;
    }
    return {files, truncated: files.length >= (scope.kind === 'compare' ? 300 : 3000)};
  }

  async read(repo: string, number: number, input: PullDiffRequest): Promise<PullDiffFile> {
    pullPath(number);
    if (!input?.path || typeof input.path !== 'string') throw new Error('Invalid file.');
    checkSha(input.headSha);
    checkSha(input.baseSha);
    if (input.range && input.range.kind !== 'commit' && input.range.kind !== 'compare') throw new Error('Invalid comparison.');
    const scope = input.range ?? {kind: 'pull', number, head: input.headSha, base: input.baseSha};
    for (let page = 1; page <= 30; page++) {
      const {items, more, fork} = await this.page(repo, scope, page);
      const row = items.find(item => item.file.path === input.path);
      if (row) {
        const deleted = row.file.status === 'DELETED';
        // GitHub provides the surviving blob SHA, i.e. the old blob for a removal.
        const sha = checkSha(row.sha);
        const text = await this.blob(repo, sha).catch(async error => {
          if (!(error instanceof RequestError) || error.reason !== 'notFound') throw error;
          const source = fork ?? (await (await this.get(repo, pullPath(number))).json()).head?.repo?.full_name;
          if (!isGitHubRepositoryName(source) || source.toLowerCase() === repo.toLowerCase()) throw error;
          return this.blob(source, sha);
        });
        return {
          text, deleted, patch: row.patch, additions: row.additions, deletions: row.deletions,
          status: row.file.status, previousPath: row.file.previousPath
        };
      }
      if (!more) break;
    }
    throw new RequestError('truncated', 'GitHub did not return this file for the selected changes.');
  }
}
