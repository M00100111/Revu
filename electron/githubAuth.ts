import {app, clipboard, ipcMain, net, safeStorage, shell, type BrowserWindow} from 'electron';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {GitHubAuth} from '../server/githubAuth';
import {GitHubCode} from '../server/githubCode';
import {getGitHubRepository} from '../server/githubApi';
import {githubAccessUrl} from '../server/githubAccess';
import {githubPushDestinations, githubRemotes} from '../server/githubRepository';
import {createPushRefresh} from '../server/githubPushes';
import {gitWorktree, type GitPageService} from '../server/gitPage';
import type {GitHubAuthAction} from '../shared/githubAuth';
import type {GitHubBranch, GitHubPushTarget} from '../shared/github';
import type {PullFilter} from '../shared/githubPullRequests';
import type {CommentInput, FileComparison, GitHubChangesApi, PullDiffRequest, ReviewInput} from '../shared/githubChanges';

export function attachGitHub(main: BrowserWindow, git: GitPageService, projectRoot: (id: string) => string) {
  const file = join(app.getPath('userData'), 'github-auth.bin');
  const pushRefresh = createPushRefresh(repo => {
    if (!main.isDestroyed() && !main.webContents.isDestroyed()) main.webContents.send('revu:github-push-refresh', repo);
  });
  let code: GitHubCode | undefined;
  const auth = new GitHubAuth({
    request: (url, options) => net.fetch(url, options),
    async read() {
      try {
        const decrypted = await safeStorage.decryptStringAsync(readFileSync(file));
        const session = JSON.parse(decrypted.result);
        if (!session?.accessToken || !session.refreshToken || !Number.isFinite(session.expiresAt)) {
          throw new Error('Invalid GitHub session.');
        }
        return session;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    remove: () => rmSync(file, {force: true}),
    async save(session, signal) {
      if (!await safeStorage.isAsyncEncryptionAvailable() ||
          (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
        throw new Error('Secure storage is unavailable.');
      }
      const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(session));
      signal.throwIfAborted();
      const temp = file + '.' + process.pid + '.tmp';
      try {
        writeFileSync(temp, encrypted, {mode: 0o600});
        renameSync(temp, file);
      } finally {
        rmSync(temp, {force: true});
      }
    },
    copy: code => clipboard.writeText(code),
    openBrowser: () => shell.openExternal('https://github.com/login/device'),
    changed: state => {
      code = undefined;
      main.webContents.send('revu:github-changed', state);
    }
  });
  type Action = GitHubAuthAction | 'remotes' | 'repository' | 'manageAccess' | 'branches' | 'directory' | 'entryCommits' | 'blob'
    | 'openPullCount' | 'recentPushes' | 'afterPush' | 'pullRequests' | 'pullCommits' | keyof GitHubChangesApi;
  ipcMain.handle('revu:github', async (event, action: Action, value: string,
    arg?: string | number | PullFilter | FileComparison | {defaultBranch: string; branches: GitHubBranch[]}
      | {targets: GitHubPushTarget[]; suggestSince?: number},
    path?: string | string[] | ReviewInput | CommentInput | PullDiffRequest, viewed?: boolean) => {
    if (event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame) {
      throw new Error('Invalid GitHub request.');
    }
    const api = code ??= new GitHubCode(auth);
    const sha = typeof arg === 'string' ? arg : '';
    switch (action) {
      case 'remotes': {
        const root = await gitWorktree(projectRoot(value));
        return root ? githubRemotes(await git.config(root)) : null;
      }
      case 'repository': return getGitHubRepository(auth, value);
      case 'openPullCount': return api.run(value, () => api.openPullCount(value));
      case 'recentPushes':
        if (!arg || typeof arg !== 'object' || !('branches' in arg) || !Array.isArray(arg.branches))
          throw new Error('Invalid branches.');
        return api.run(value, () => api.recentPushes(value, arg.defaultBranch, arg.branches));
      case 'afterPush': {
        if (!arg || typeof arg !== 'object' || !('targets' in arg) || !Array.isArray(arg.targets))
          throw new Error('Invalid push.');
        const completedAt = Date.now();
        const destinations = await githubPushDestinations(projectRoot(value), arg.targets);
        if (!destinations.size) return;
        pushRefresh.schedule(destinations.keys(), completedAt);
        const {suggestSince} = arg;
        if (suggestSince === undefined || !Number.isFinite(suggestSince) || !await auth.restoreViewer()) return;
        const client = code ??= new GitHubCode(auth);
        const results = await Promise.all([...destinations].map(([repo, targets]) =>
          client.run(repo, () => client.pushSuggestion(repo, targets, suggestSince))));
        for (const result of results) if ('data' in result && result.data) return result.data;
        return;
      }
      case 'pullCommits':
        if (typeof arg !== 'number' || (path !== undefined && typeof path !== 'string')) throw new Error('Invalid pull request.');
        return api.run(value, () => api.pullCommits(value, arg, path));
      case 'pullRequests':
        if (!arg || typeof arg !== 'object' || !('category' in arg) ||
            (path !== undefined && typeof path !== 'string')) throw new Error('Invalid pull request query.');
        return api.run(value, () => api.pullRequests(value, arg, path));
      case 'pullFiles':
      case 'pullThreads':
      case 'pendingReview':
        if (typeof arg !== 'number') throw new Error('Invalid pull request.');
        return api.run(value, async () => await api[action](value, arg));
      case 'changedFiles':
        if (!arg || typeof arg !== 'object' || !('kind' in arg)) throw new Error('Invalid comparison.');
        return api.run(value, () => api.changedFiles(value, arg));
      case 'setFileViewed':
        if (typeof arg !== 'string' || typeof path !== 'string' || typeof viewed !== 'boolean') throw new Error('Invalid file.');
        return api.run(value, () => api.setFileViewed(arg, path, viewed));
      case 'submitReview':
        if (typeof arg !== 'number' || !path || typeof path !== 'object' || !('event' in path)) throw new Error('Invalid review.');
        return api.run(value, () => api.submitReview(value, arg, path));
      case 'pullDiff':
        if (typeof arg !== 'number' || !path || typeof path !== 'object' || !('baseSha' in path)) throw new Error('Invalid diff.');
        return api.run(value, () => api.pullDiff(value, arg, path));
      case 'comment':
        if (typeof arg !== 'number' || !path || typeof path !== 'object' || !('kind' in path)) throw new Error('Invalid comment.');
        return api.run(value, () => api.comment(value, arg, path));
      case 'branches': return api.run(value, () => api.branches(value));
      case 'directory':
        if (typeof path !== 'string') throw new Error('Invalid directory.');
        return api.run(value, () => api.directory(value, sha, path));
      case 'entryCommits':
        if (!Array.isArray(path)) throw new Error('Invalid paths.');
        return api.run(value, () => api.entryCommits(value, sha, path));
      case 'blob': return api.run(value, () => api.blob(value, sha));
      case 'manageAccess': return shell.openExternal(await githubAccessUrl(auth, value));
      default: return auth.run(action);
    }
  });
  main.on('closed', () => {
    pushRefresh.dispose();
    auth.dispose();
    ipcMain.removeHandler('revu:github');
  });
}
