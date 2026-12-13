import {app, clipboard, ipcMain, net, safeStorage, shell, type BrowserWindow} from 'electron';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {GitHubAuth} from '../server/githubAuth';
import {GitHubCode} from '../server/githubCode';
import {getGitHubRepository} from '../server/githubApi';
import {githubRemotes} from '../server/githubRepository';
import {gitWorktree, type GitPageService} from '../server/gitPage';
import type {GitHubAuthAction} from '../shared/githubAuth';
import type {PullFilter} from '../shared/githubPullRequests';

export function attachGitHub(main: BrowserWindow, git: GitPageService, projectRoot: (id: string) => string) {
  const file = join(app.getPath('userData'), 'github-auth.bin');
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
    | 'openPullCount' | 'pullRequests' | 'pullCommits';
  ipcMain.handle('revu:github', async (event, action: Action, value: string, arg?: string | number | PullFilter, path?: string | string[]) => {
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
      case 'pullCommits':
        if (typeof arg !== 'number' || Array.isArray(path)) throw new Error('Invalid pull request.');
        return api.run(value, () => api.pullCommits(value, arg, path));
      case 'pullRequests':
        if (!arg || typeof arg !== 'object' || Array.isArray(path)) throw new Error('Invalid pull request query.');
        return api.run(value, () => api.pullRequests(value, arg, path));
      case 'branches': return api.run(value, () => api.branches(value));
      case 'directory':
        if (typeof path !== 'string') throw new Error('Invalid directory.');
        return api.run(value, () => api.directory(value, sha, path));
      case 'entryCommits':
        if (!Array.isArray(path)) throw new Error('Invalid paths.');
        return api.run(value, () => api.entryCommits(value, sha, path));
      case 'blob': return api.run(value, () => api.blob(value, sha));
      case 'manageAccess': return shell.openExternal('https://github.com/settings/installations');
      default: return auth.run(action);
    }
  });
  main.on('closed', () => {
    auth.dispose();
    ipcMain.removeHandler('revu:github');
  });
}
