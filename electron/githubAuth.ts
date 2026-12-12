import {app, clipboard, ipcMain, net, safeStorage, shell, type BrowserWindow} from 'electron';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {GitHubAuth} from '../server/githubAuth';
import type {GitHubAuthAction} from '../shared/githubAuth';

export function attachGitHubAuth(main: BrowserWindow) {
  const file = join(app.getPath('userData'), 'github-auth.bin');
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
    changed: state => main.webContents.send('revu:github-changed', state)
  });
  ipcMain.handle('revu:github', (event, action: GitHubAuthAction) => {
    if (event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame) {
      throw new Error('Invalid GitHub request.');
    }
    return auth.run(action);
  });
  main.on('closed', () => {
    auth.dispose();
    ipcMain.removeHandler('revu:github');
  });
}
