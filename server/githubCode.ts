import {decodeCodeText} from '../shared/codeSource';
import {githubPreviewLimit, type GitHubBranch, type GitHubCodeError, type GitHubCodeResult,
  type GitHubCommit, type GitHubDirectory, type GitHubEntry} from '../shared/github';
import {githubRequestError} from './githubApi';
import type {GitHubAuth} from './githubAuth';
import {isGitHubRepositoryName} from './githubRepository';

class RequestError extends Error {
  constructor(readonly code: GitHubCodeError) { super(code); }
}

function checkSha(value: string) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/i.test(value)) throw new Error('Invalid SHA');
  return value;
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
  private trees = cache<Tree | null>(4);
  private folders = cache<GitHubEntry[]>(40);
  private files = cache<string>(8);
  private retryAt = 0;

  constructor(private auth: Pick<GitHubAuth, 'get'>) {}

  async run<T>(fullName: string, load: () => Promise<T>): Promise<GitHubCodeResult<T>> {
    if (!isGitHubRepositoryName(fullName)) throw new Error('Invalid GitHub repository.');
    try {
      return {data: await load()};
    } catch (error) {
      return {error: error instanceof RequestError ? error.code : 'offline'};
    }
  }

  private async request(repo: string, path: string) {
    if (Date.now() < this.retryAt) throw new RequestError('limited');
    const response = await this.auth.get('/repos/' + repo + path);
    const error = githubRequestError(response);
    if (error === 'limited') {
      const delay = Number(response.headers.get('retry-after')) * 1000;
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
      this.retryAt = delay ? Date.now() + delay : reset > Date.now() ? reset : Date.now() + 60000;
    }
    if (error) throw new RequestError(error);
    return response;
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
