// Run with Electron after npm run build. All Git commands use temporary local repositories.
const {app, BrowserWindow} = require('electron');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {mkdtempSync, mkdirSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const profile = mkdtempSync(join(tmpdir(), 'revu-git-page-'));
const repository = join(profile, 'repository');
const nested = join(repository, 'nested');
const plain = join(profile, 'plain');
const remote = join(profile, 'local remote');
for (const path of [nested, plain, remote]) mkdirSync(path, {recursive: true});
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = join(profile, 'global.gitconfig');
process.env.GIT_TERMINAL_PROMPT = '0';
delete process.env.REVU_DEV_URL;
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', windowsHide: true}).trim();
git(repository, 'init', '-q');
git(repository, 'remote', 'add', 'origin', remote);
git(remote, 'init', '-q', '-b', 'main');
git(remote, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  'commit', '-q', '--allow-empty', '-m', 'Initial commit');
writeFileSync(join(profile, 'open-folders.json'), JSON.stringify([nested, plain]));
app.setPath('userData', profile);
app.setAppPath(resolve(__dirname, '..'));

function evaluate(win, action, ...args) {
  return win.webContents.executeJavaScript('(' + action + ')(...' + JSON.stringify(args) + ')', true);
}

async function until(check, label) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(60);
  }
  throw new Error('Timed out waiting for ' + label);
}

const has = (win, selector) => evaluate(win, css => Boolean(document.querySelector(css)), selector);
const contents = (win, selector) => evaluate(win, css => document.querySelector(css)?.textContent ?? '', selector);
async function click(win, selector, text) {
  await until(() => evaluate(win, (css, text) => {
    const target = [...document.querySelectorAll(css)].find(node => text === null || node.textContent.trim() === text);
    if (!target || target.disabled) return false;
    target.click();
    return true;
  }, selector, text ?? null), text ?? selector);
}

async function input(win, label, value) {
  const selector = 'input[aria-label="' + label + '"]';
  await until(() => has(win, selector), label);
  await evaluate(win, (label, value) => {
    const field = document.querySelector('input[aria-label="' + label + '"]');
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
    field.dispatchEvent(new Event('input', {bubbles: true}));
  }, label, value);
  await evaluate(win, css => document.querySelector(css).blur(), selector);
}

const sidebar = 'aside[aria-label="Git"]';
const dialog = ':is(dialog,[role="dialog"])';
const close = async win => {
  await click(win, dialog + ' button[aria-label="Close"]');
  await until(async () => !(await has(win, dialog)), 'dialog closed');
};
const chooseProject = async (win, name) => {
  await click(win, sidebar + ' .project-dropdown-trigger');
  await click(win, '[role=option]', name);
};

async function checkGitPage(win) {
  // Capture only the five-minute timeout. Git still starts real processes and emits real IPC events.
  await evaluate(win, () => {
    const set = window.setTimeout.bind(window);
    const clear = window.clearTimeout.bind(window);
    const pending = new Map();
    window.setTimeout = (callback, ms, ...args) => {
      if (typeof callback !== 'function' || ms < 299000 || ms > 300000 || ms == null)
        return set(callback, ms, ...args);
      const id = set(() => run(), ms);
      function run() {
        pending.delete(id);
        clear(id);
        callback(...args);
      }
      pending.set(id, run);
      return id;
    };
    window.clearTimeout = id => {pending.delete(id); clear(id);};
    window.gitFetchTimers = pending;
  });
  const timerCount = () => evaluate(win, () => window.gitFetchTimers.size);
  await click(win, '[aria-label="Git"].activity-button');
  await until(async () => (await contents(win, sidebar + ' .project-dropdown-trigger')) === 'nested', 'active subdirectory project');
  await click(win, '[aria-label="Git Command History"]');
  await until(async () => /git fetch --all[\s\S]*Auto[\s\S]*Succeeded/.test(await contents(win, dialog)), 'automatic Fetch in history');
  await click(win, '.git-command-summary');
  await until(async () => (await contents(win, '.git-command-output')).includes('main'), 'first Fetch output in expanded history');
  assert.equal(git(repository, 'rev-parse', 'refs/remotes/origin/main'), git(remote, 'rev-parse', 'HEAD'));
  assert.equal((await contents(win, '.git-last-command')).includes('git fetch'), false);
  git(remote, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-q', '--allow-empty', '-m', 'Periodic fetch fixture');
  await until(async () => (await timerCount()) === 1, 'five-minute Fetch scheduled');
  await evaluate(win, () => {window.gitFetchTimers.values().next().value();});
  await until(() => evaluate(win, () => document.querySelectorAll('.git-command-summary [data-status=Succeeded]').length === 2),
    'second automatic Fetch completed');
  assert.equal(git(repository, 'rev-parse', 'refs/remotes/origin/main'), git(remote, 'rev-parse', 'HEAD'));
  assert.equal((await contents(win, '.git-last-command')).includes('git fetch'), false);
  await close(win);
  await click(win, 'button[aria-label="Fetch"]');
  await until(async () => /git fetch --all[\s\S]*Succeeded/.test(await contents(win, '.git-last-command')), 'last manual Fetch');
  await click(win, '.git-last-command');
  await until(() => has(win, '.git-command-popover'), 'command output');
  await click(win, '[aria-label="Git Command History"]');
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-summary').length), 3);
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-source').length), 2);
  await close(win);

  await chooseProject(win, 'plain');
  await click(win, 'button', 'git init .');
  await until(async () => (await contents(win, '.git-last-command')).includes('Succeeded'), 'repository initialized');
  assert.equal(git(plain, 'rev-parse', '--is-inside-work-tree'), 'true');
  await click(win, '[aria-label="Git Settings"]');
  await input(win, 'User name', 'Revu Fixture');
  await input(win, 'Email', 'fixture@example.invalid');
  await click(win, dialog + ' button', 'Add');
  await input(win, 'New remote name', 'backup');
  await input(win, 'New remote URL', remote);
  await click(win, dialog + ' button', 'Save');
  await until(async () => !(await has(win, dialog)), 'saved local settings');
  assert.equal(git(plain, 'config', '--local', 'user.name'), 'Revu Fixture');
  assert.equal(git(plain, 'config', '--local', 'user.email'), 'fixture@example.invalid');
  assert.equal(git(plain, 'remote', 'get-url', 'backup'), remote);

  await click(win, '[aria-label="Separate Git window"]');
  const detachedGit = () => BrowserWindow.getAllWindows().find(other => other !== win && other.getTitle() === 'Git · Revu');
  await until(() => detachedGit()?.isVisible(), 'detached Git window');
  await until(async () => (await contents(detachedGit(), sidebar + ' .project-dropdown-trigger')) === 'plain', 'selection preserved across detach');
  win.focus();
  await until(() => win.isFocused(), 'main window focused for settings input');
  await click(win, '.activity-button[aria-label="Settings"]');
  await click(win, '.settings-categories button', 'Git');
  assert.equal(await evaluate(win, () => document.querySelector('.settings-categories .active').previousElementSibling.textContent), 'Editor');
  await until(async () => (await timerCount()) === 1, 'detached Git has a periodic Fetch scheduled');
  await click(win, '[aria-label="Auto Fetch"] button', 'Off');
  await until(async () => (await timerCount()) === 0, 'turning off Auto Fetch cancels the timer while Git remains open');
  await input(win, 'Command history limit', '1');
  await click(win, '[aria-label="Merge all windows"]');
  await until(async () => !detachedGit() && await has(win, sidebar), 'Git docked back in main window');
  await click(win, '.activity-button[aria-label="File"]');
  await click(win, '.activity-button[aria-label="Git"]');
  await until(async () => (await contents(win, sidebar + ' .project-dropdown-trigger')) === 'nested', 're-entering Git follows the active editor project');
  await click(win, '[aria-label="Git Command History"]');
  await until(async () => (await contents(win, dialog)).split('git fetch --all').length === 2, 'history limit applied to other repository');
  assert.equal((await contents(win, dialog)).includes('Auto'), false);
  await close(win);
  await chooseProject(win, 'plain');
  await click(win, '.activity-button[aria-label="Settings"]');
  await click(win, '.settings-categories button', 'Git');
  await click(win, '[aria-label="Follow Active Project"] button', 'Off');
  await click(win, '.activity-button[aria-label="Git"]');
  await until(async () => (await contents(win, sidebar + ' .project-dropdown-trigger')) === 'plain', 'manual project retained with follow disabled');
}

app.once('browser-window-created', (_event, win) => {
  win.once('show', () => checkGitPage(win).then(() => {
    console.log('Git page integration checks passed.');
    app.exit(0);
  }).catch(async error => {
    console.error(error);
    console.error(await evaluate(win, () => ({
      preferences: localStorage.getItem('revu-git-preferences'),
      project: document.querySelector('aside[aria-label="Git"] .project-dropdown-trigger')?.textContent,
      dialog: document.querySelector('dialog')?.innerText,
    })).catch(() => 'Renderer unavailable.'));
    app.exit(1);
  }));
});
require('../dist-electron/main.cjs');
