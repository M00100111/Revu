import {decodeCodeText} from '../shared/codeSource';
import {githubCompareUrl, githubHistoryBatchSize, githubPreviewLimit, type GitHubEntryCommit, type GitHubBranch,
  type GitHubCommit, type GitHubDirectory, type GitHubEntry} from '../shared/github';
import {checkSha, getGitHubRepository, githubRequestError, RequestError} from './githubApi';
import type {GitHubAuth} from './githubAuth';
import {isGitHubRepositoryName} from './githubRepository';
import {getOpenPullCount, getPullCommits, getPullRequests} from './githubPullRequests';
import {getRecentPushes} from './githubPushes';
import type {PullFilter} from '../shared/githubPullRequests';
import {getPullFiles, getPendingReview, setFileViewed, submitReview} from './githubChanges';
import {GitHubDiffs} from './githubDiff';
import {getPullThreads, postComment} from './githubComments';
import type {ChangeResult, CommentInput, FileComparison, PullDiffRequest, ReviewInput} from '../shared/githubChanges';

function retryTime(response: Response) {
  const delay = Number(response.headers.get('retry-after')) * 1000;
  const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
  return delay ? Date.now() + delay : reset > Date.now() ? reset : Date.now() + 60000;
}

function historyQuery(repo: string, sha: string, paths: string[]) {
  const [owner, name] = repo.split('/');
  const variables: Record<string, string> = {owner, name, sha};
  const fields = paths.map((path, i) => {
    variables['path' + i] = path;
    return `row${i}: history(first: 1, path: $path${i}) { nodes { messageHeadline committedDate } }`;
  });
  const argumentsList = paths.map((_, i) => '$path' + i + ': String!');
  const query = `query EntryCommits($owner: String!, $name: String!, $sha: GitObjectID!, ${argumentsList.join(', ')}) {
    repository(owner: $owner, name: $name) {
      object(oid: $sha) { ... on Commit { ${fields.join('\n')} } }
    }
  }`;
  return {query, variables};
}

// Only immutable objects are cached. Share pending requests, but allow failures to be retried.
function cache<T>(capacity: number) {
  const items = new Map<string, Promise<T>>();
  return (key: string, load: () => Promise<T>) => {
    const hit = items.get(key);
    if (hit) {
      items.delete(key);
      items.set(key, hit);
      return hit;
    }
    const request = load().catch(error => {
      if (items.get(key) === request) items.delete(key);
      throw error;
    });
    if (items.size >= capacity) items.delete(items.keys().next().value!);
    items.set(key, request);
    return request;
  };
}

type Commit = GitHubCommit & {tree: string};
type Tree = Map<string, GitHubEntry[]>;

function indexTree(entries: GitHubEntry[]) {
  const tree: Tree = new Map([['', []]]);
  for (const item of entries) {
    const {path, type, sha, size} = item;
    checkSha(sha);
    const index = path.lastIndexOf('/');
    const parent = index < 0 ? '' : path.slice(0, index);
    if (!tree.has(parent)) tree.set(parent, []);
    tree.get(parent)!.push({path, type, sha, size});
    if (type === 'tree' && !tree.has(path)) tree.set(path, []);
  }
  return tree;
}

function listEntries(tree: Tree, path: string) {
  return tree.get(path)!.map(entry => {
    while (entry.type === 'tree') {
      const children = tree.get(entry.path);
      if (children?.length !== 1 || children[0].type !== 'tree') break;
      entry = children[0];
    }
    return entry;
  }).sort((a, b) => Number(b.type === 'tree') - Number(a.type === 'tree') ||
    a.path.localeCompare(b.path, 'en', {numeric: true, sensitivity: 'base'}));
}

export class GitHubCode {
  private commits = cache<Commit | null>(600);
  private entryHistory = cache<GitHubEntryCommit | null>(600);
  private ahead = cache<boolean>(64);
  private trees = cache<Tree | null>(4);
  private folders = cache<GitHubEntry[]>(40);
  private files = cache<string>(8);
  private retryAt = 0;
  private graphqlRetryAt = 0;
  private pendingQueries = new Map<string, Promise<unknown>>();
  private reviewVersion = 0;

  private diffs = new GitHubDiffs((repo, path) => this.request(repo, path), (repo, sha) => this.blob(repo, sha));

  constructor(private auth: Pick<GitHubAuth, 'get' | 'graphql'> & Partial<Pick<GitHubAuth, 'viewerLogin' | 'post'>>) {}

  async run<T>(fullName: string, load: () => Promise<T>): Promise<ChangeResult<T>> {
    if (!isGitHubRepositoryName(fullName)) throw new Error('Invalid GitHub repository.');
    try {
      return {data: await load()};
    } catch (error) {
      if (!(error instanceof RequestError)) return {error: 'offline'};
      return {error: error.code, ...(error.detail && {message: error.detail}), ...(error.reason && {reason: error.reason})};
    }
  }

  private async request(repo: string, path: string, body?: Record<string, string | number>) {
    if (Date.now() < this.retryAt) throw new RequestError('limited');
    const route = '/repos/' + repo + path;
    const response = body ? await this.auth.post?.(route, body) : await this.auth.get(route);
    if (!response) throw new Error('Missing GitHub transport.');
    const error = githubRequestError(response);
    if (error === 'limited') this.retryAt = retryTime(response);
    if (error) {
      const data = body ? await response.json().catch(() => null) : null;
      const message = data?.errors?.[0]?.message ?? data?.message;
      throw new RequestError(error, typeof message === 'string' ? message.slice(0, 500) : undefined,
        response.status === 404 ? 'notFound' : undefined);
    }
    return response;
  }

  async entryCommits(repo: string, sha: string, paths: string[]) {
    checkSha(sha);
    if (paths.length > githubHistoryBatchSize || paths.some(path => typeof path !== 'string' || !path)) {
      throw new Error('Invalid history batch.');
    }
    // Cache each path independently so overlapping batches can share in-flight work.
    // Start the query after the synchronous cache lookups have collected all misses.
    const missing: string[] = [];
    let batch: Promise<(GitHubEntryCommit | null)[]> | undefined;
    return Promise.all(paths.map(path => this.entryHistory(repo + '/' + sha + '/' + path, () => {
      const index = missing.push(path) - 1;
      batch ??= Promise.resolve().then(() => this.fetchEntryHistory(repo, sha, missing));
      return batch.then(commits => commits[index]);
    })));
  }

  private graphql = <T>(query: string, variables: Record<string, string | number>): Promise<T> => {
    // A refresh after a write must not join a read started before the write.
    const key = JSON.stringify([this.reviewVersion, query, variables]);
    const pending = this.pendingQueries.get(key);
    if (pending) return pending as Promise<T>;
    const request = this.requestGraphQL(query, variables).finally(() => this.pendingQueries.delete(key));
    this.pendingQueries.set(key, request);
    return request;
  };

  openPullCount(repo: string) {
    return getOpenPullCount(this.graphql, repo);
  }

  recentPushes(repo: string, defaultBranch: string, branches: GitHubBranch[], startedAt?: number) {
    return getRecentPushes(path => this.request(repo, path), repo, this.auth.viewerLogin, defaultBranch, branches,
      (base, head) => this.ahead(repo + '/' + base + '...' + head, async () => {
        const response = await this.request(repo, '/compare/' + base + '...' + head + '?per_page=1');
        const data = await response.json();
        if (!Number.isSafeInteger(data?.ahead_by) || data.ahead_by < 0) throw new Error('Invalid comparison.');
        return data.ahead_by > 0;
      }), startedAt);
  }

  async pushSuggestion(repo: string, targets: GitHubBranch[], startedAt: number) {
    const login = this.auth.viewerLogin;
    if (!login) return;
    const result = await getGitHubRepository(this.auth, repo);
    if (result.status !== 'ready') return;
    const {repository} = result;
    const {defaultBranch, fullName} = repository;
    const candidates = targets.filter(target => target.name !== defaultBranch);
    if (!candidates.length) return;
    // Use the successfully pushed tips rather than paging through every branch again.
    const ref = await this.request(fullName, '/branches/' + encodeURIComponent(defaultBranch));
    const base = checkSha((await ref.json()).commit.sha);
    const [push] = await this.recentPushes(fullName, defaultBranch,
      [{name: defaultBranch, sha: base}, ...candidates], startedAt);
    if (push && this.auth.viewerLogin === login) {
      return {key: repository.id + ':' + push.id, url: githubCompareUrl(repository, push.branch)};
    }
  }

  pullRequests(repo: string, filter: PullFilter, after?: string) {
    return getPullRequests(this.graphql, repo, filter, after);
  }

  pullCommits(repo: string, number: number, after?: string) {
    return getPullCommits(this.graphql, repo, number, after);
  }

  pullFiles(repo: string, number: number) {
    return getPullFiles(this.graphql, path => this.request(repo, path), this.diffs, repo, number, this.auth.viewerLogin);
  }

  async changedFiles(repo: string, range: FileComparison) {
    if (range?.kind !== 'commit' && range?.kind !== 'compare') throw new Error('Invalid comparison.');
    return this.diffs.list(repo, range);
  }

  pullDiff(repo: string, number: number, input: PullDiffRequest) {
    return this.diffs.read(repo, number, input);
  }

  comment(repo: string, number: number, input: CommentInput) {
    return postComment(this.graphql, (path, body) => this.request(repo, path, body), repo, number, this.auth.viewerLogin, input)
      .finally(() => { this.reviewVersion++; });
  }

  pullThreads(repo: string, number: number) {
    return getPullThreads(this.graphql, repo, number);
  }

  pendingReview(repo: string, number: number) {
    return getPendingReview(this.graphql, repo, number, this.auth.viewerLogin);
  }

  setFileViewed(pullId: string, path: string, viewed: boolean) {
    return setFileViewed(this.graphql, pullId, path, viewed);
  }

  submitReview(repo: string, number: number, input: ReviewInput) {
    return submitReview(this.graphql, repo, number, this.auth.viewerLogin, input)
      .finally(() => { this.reviewVersion++; });
  }

  private async requestGraphQL(query: string, variables: Record<string, string | number>) {
    if (Date.now() < this.graphqlRetryAt) throw new RequestError('limited');
    const response = await this.auth.graphql(query, variables);
    const error = githubRequestError(response);
    const body = await response.json().catch(() => null);
    const errors: {type?: string; message?: string}[] = body?.errors ?? [];
    const limited = errors.some(item => item.type === 'RATE_LIMITED' || /rate limit/i.test(item.message ?? ''));
    if (error === 'limited' || limited || (errors.length && response.headers.get('x-ratelimit-remaining') === '0')) {
      this.graphqlRetryAt = retryTime(response);
      throw new RequestError('limited');
    }
    const message = query.trimStart().startsWith('mutation ') ? errors[0]?.message ?? body?.message : undefined;
    const detail = typeof message === 'string' ? message.slice(0, 500) : undefined;
    if (error) throw new RequestError(error, detail, response.status === 404 ? 'notFound' : undefined);
    if (errors.some(item => item.type === 'FORBIDDEN')) {
      throw new RequestError('inaccessible', detail);
    }
    if (errors.some(item => item.type === 'NOT_FOUND')) throw new RequestError('inaccessible', detail, 'notFound');
    if (errors.length || !body?.data) throw new RequestError('offline', detail);
    return body.data;
  }

  private async fetchEntryHistory(repo: string, sha: string, paths: string[]) {
    const {query, variables} = historyQuery(repo, sha, paths);
    const data = await this.graphql<{repository: {object: Record<string, {nodes: {messageHeadline: string; committedDate: string}[]}>}}>(query, variables);
    const commit = data.repository?.object;
    if (!commit) throw new RequestError('offline');
    return paths.map((_, i) => {
      const nodes = commit['row' + i]?.nodes;
      if (!Array.isArray(nodes)) throw new RequestError('offline');
      if (!nodes.length) return null;
      const item = nodes[0];
      if (typeof item?.messageHeadline !== 'string' || typeof item?.committedDate !== 'string') {
        throw new RequestError('offline');
      }
      return {message: item.messageHeadline, date: item.committedDate};
    });
  }

  async branches(repo: string) {
    const branches = new Map<string, GitHubBranch>();
    for (let page = 1; ; page++) {
      const response = await this.request(repo, '/branches?per_page=100&page=' + page);
      for (const branch of await response.json()) {
        branches.set(branch.name, {name: branch.name, sha: checkSha(branch.commit.sha)});
      }
      if (!response.headers.get('link')?.includes('rel="next"')) break;
    }
    return [...branches.values()];
  }

  latestCommit(repo: string, sha: string, path: string) {
    const query = new URLSearchParams({sha: checkSha(sha), per_page: '1'});
    if (path) query.set('path', path);
    return this.commits(repo + '?' + query, async () => {
      const response = await this.request(repo, '/commits?' + query);
      const [item] = await response.json();
      if (!item) return null;
      const {commit, author} = item;
      const avatar = author?.avatar_url;
      return {
        sha: checkSha(item.sha), tree: checkSha(commit.tree.sha),
        author: String(author?.login || commit.author?.name || 'Unknown'),
        avatar: typeof avatar === 'string' && avatar.startsWith('https://avatars.githubusercontent.com/') ? avatar : undefined,
        message: String(commit.message).split(/\r?\n/, 1)[0],
        date: String(commit.committer?.date || commit.author?.date || '')
      };
    });
  }

  async directory(repo: string, sha: string, path: string): Promise<GitHubDirectory> {
    const head = await this.latestCommit(repo, sha, '');
    if (!head) return {path: '', commit: null, entries: []};
    const tree = await this.trees(repo + '/' + head.tree, async () => {
      const response = await this.request(repo, '/git/trees/' + head.tree + '?recursive=1');
      const data = await response.json();
      return data.truncated ? null : indexTree(data.tree);
    });
    if (tree && !tree.has(path)) path = '';
    const entries = tree ? listEntries(tree, path) : await this.walk(repo, head.tree, path);
    if (!entries) return this.directory(repo, sha, '');
    const commit = path ? await this.latestCommit(repo, sha, path) : head;
    return {path, entries, commit};
  }

  // Large repositories can exceed the recursive tree limit. Descend by tree SHA instead.
  private async walk(repo: string, sha: string, path: string) {
    const children = (id: string) => this.folders(repo + '/' + id, async () => {
      const response = await this.request(repo, '/git/trees/' + checkSha(id));
      const data = await response.json();
      if (data.truncated) throw new RequestError('truncated');
      return data.tree as GitHubEntry[];
    });
    let entries = await children(sha);
    for (const part of path ? path.split('/') : []) {
      const child = entries.find(item => item.type === 'tree' && item.path === part);
      if (!child) return null;
      entries = await children(child.sha);
    }
    return listEntries(indexTree(entries), '').map(entry => ({...entry, path: path ? path + '/' + entry.path : entry.path}));
  }

  blob(repo: string, sha: string) {
    return this.files(repo + '/' + checkSha(sha), async () => {
      const response = await this.request(repo, '/git/blobs/' + sha);
      const {size, encoding, content} = await response.json();
      if (size > githubPreviewLimit) throw new RequestError('large');
      if (encoding !== 'base64' || typeof content !== 'string') throw new Error('Invalid blob');
      const bytes = Buffer.from(content, 'base64');
      if (bytes.length > githubPreviewLimit) throw new RequestError('large');
      const source = decodeCodeText(bytes);
      if (source.issue === 'binary') throw new RequestError('binary');
      if (source.issue === 'invalid-encoding') throw new RequestError('encoding');
      return source.text;
    });
  }
}
