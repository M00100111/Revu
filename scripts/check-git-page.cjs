// Run with Electron after npm run build. All Git commands use temporary local repositories.
const {app, BrowserWindow} = require('electron');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {existsSync, mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync} = require('node:fs');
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

async function checkStatus(win) {
  const staged = 'section[aria-label="Staging Area"]';
  const working = 'section[aria-label="Working Directory"]';
  const file = 'sample.txt';
  const fileButton = ' button.git-status-file[aria-label="' + file + '"]';
  const view = name => click(win, '[aria-label="Git view"] button', name);
  const execute = () => click(win, dialog + ' button', 'Execute');
  const closeDialog = async () => {
    if (await has(win, dialog)) await close(win);
  };

  await view('History');
  await until(async () => (await contents(win, '.git-commit-history')).includes('No commits yet'), 'unborn History');
  await view('Status');
  writeFileSync(join(plain, file), 'index version\n');
  writeFileSync(join(plain, 'extra.txt'), 'untracked file\n');
  await click(win, working + ' button[aria-label="Clear"]');
  assert.equal(await contents(win, '.git-action-preview'), 'git clean -fd');
  assert.ok(await has(win, 'dialog label[title="Requires an initial commit."] input:disabled'));
  await close(win);
  await click(win, working + ' button[aria-label="Stage ' + file + '"]');
  await until(() => has(win, staged + fileButton), 'file staged from working directory');
  writeFileSync(join(plain, file), 'working version\n');
  await until(() => has(win, working + fileButton), 'staged file with a further working change');
  assert.ok(await has(win, staged + fileButton));
  await click(win, staged + fileButton);
  await until(async () => (await contents(win, '.git-staged-bubble')).includes('index version'), 'staged diff shows index contents');
  assert.equal((await contents(win, '.git-staged-bubble')).includes('working version'), false);
  await click(win, '.git-staged-bubble button', 'Open Preview');
  await until(async () => (await contents(win, '.tab.active')).includes(file + ' · Staged'), 'staged virtual tab selected');
  await until(async () => (await contents(win, '.main .view-lines')).includes('index'), 'staged virtual editor');
  await click(win, working + fileButton);
  await until(async () => (await contents(win, '.tab.active .tab-select')).trim() === file, 'working file in Editor');
  await until(async () => (await contents(win, '.main .view-lines')).includes('working'), 'Editor displays disk content');
  const message = 'Stage-two commit\n\nOnly the index belongs in this commit.';
  await evaluate(win, message => {
    const field = document.querySelector('textarea[aria-label="Commit message"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, message);
    field.dispatchEvent(new Event('input', {bubbles: true}));
  }, message);
  await evaluate(win, css => document.querySelector(css).dispatchEvent(new MouseEvent('dblclick', {bubbles: true, detail: 2})),
    working + fileButton);
  await until(() => has(win, '.review-file-row.active button[title="sample.txt"]'), 'double click selects working file in Review');
  await click(win, '.activity-button[aria-label="Git"]');
  await until(() => has(win, staged + fileButton), 'staged file remains visible after returning from Review');
  assert.equal(await evaluate(win, () => document.querySelector('textarea[aria-label="Commit message"]').value), message,
    'the full multiline commit draft survives a visit to Review');
  await click(win, 'button[aria-label="Commit"]');
  await until(() => has(win, '.git-commit-row[aria-pressed=true]'), 'commit opens History with selection');
  const sha = git(plain, 'rev-parse', 'HEAD');
  assert.equal(await evaluate(win, () => document.querySelector('.git-commit-row[aria-pressed=true]').dataset.sha), sha);
  assert.equal(git(plain, 'log', '-1', '--pretty=%B'), message);
  assert.equal(git(plain, 'show', 'HEAD:' + file), 'index version');
  assert.equal(readFileSync(join(plain, file), 'utf8').trim(), 'working version');
  assert.ok(existsSync(join(plain, 'extra.txt')));

  await view('Status');
  await click(win, working + ' button[aria-label="Stage ' + file + '"]');
  await until(() => has(win, staged + fileButton), 'modified file staged for clear');
  const clearCommand = 'git reset --hard HEAD && git clean -fd';
  await click(win, working + ' button[aria-label="Clear"]');
  await until(async () => (await contents(win, dialog)).includes(clearCommand), 'combined clear preview');
  await click(win, 'dialog label', 'Clear Unstaged Changes');
  assert.equal(await contents(win, '.git-action-preview'), 'git clean -fd');
  assert.equal(await evaluate(win, () => document.querySelectorAll('dialog input:checked').length), 1);
  await click(win, 'dialog label', 'Clear Staged Changes');
  assert.equal(await contents(win, '.git-action-preview'), clearCommand);

  // Hold the fixture index lock so the first command fails. The next step must leave the untracked file intact.
  const lock = join(plain, '.git', 'index.lock');
  writeFileSync(lock, '', {flag: 'wx'});
  try {
    await execute();
    await until(async () => (await contents(win, '.git-last-command')).includes('Failed'), 'failed clear recorded');
    assert.ok(existsSync(join(plain, 'extra.txt')));
  } finally {
    unlinkSync(lock);
  }
  await closeDialog();
  await click(win, '.git-last-command');
  await until(() => has(win, '.git-command-popover .git-command-step [data-status="Not run"]'), 'remaining clear step skipped');
  await click(win, '.git-last-command');
  await click(win, working + ' button[aria-label="Clear"]');
  await execute();
  await until(async () => (await contents(win, '.git-last-command')).includes('Succeeded'), 'retried clear succeeds');
  assert.equal(git(plain, 'status', '--porcelain'), '');
  assert.equal(readFileSync(join(plain, file), 'utf8').trim(), 'index version');
  assert.equal(existsSync(join(plain, 'extra.txt')), false);
  await click(win, '[aria-label="Git Command History"]');
  await click(win, '.git-command-summary');
  await until(() => evaluate(win, () => document.querySelectorAll('dialog .git-command-step [data-status=Succeeded]').length === 2),
    'both successful steps share one history entry');
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-summary').length), 1);
  await close(win);

  // An opened subdirectory can show and navigate a changed file elsewhere in the same working tree.
  await chooseProject(win, 'nested');
  writeFileSync(join(repository, 'sibling.txt'), 'parent working tree\n');
  const sibling = working + ' button.git-status-file[aria-label="sibling.txt"]';
  await click(win, sibling);
  await until(async () => (await contents(win, '.tab.active .tab-select')).includes('sibling.txt'), 'repo-root sibling in Editor');
  await evaluate(win, css => document.querySelector(css).dispatchEvent(new MouseEvent('dblclick', {bubbles:true, detail:2})), sibling);
  await until(() => has(win, '.review-file-row.active button[title="sibling.txt"]'), 'repo-root sibling in Review');
}

app.once('browser-window-created', (_event, win) => {
  win.once('show', () => checkGitPage(win).then(() => checkStatus(win)).then(() => {
    console.log('Git page integration checks passed.');
    app.exit(0);
  }).catch(async error => {
    console.error(error);
    console.error(await evaluate(win, () => ({
      preferences: localStorage.getItem('revu-git-preferences'),
      project: document.querySelector('aside[aria-label="Git"] .project-dropdown-trigger')?.textContent,
      dialog: document.querySelector('dialog')?.innerText,
      gitDetail: document.querySelector('.git-detail')?.innerText,
      activeTab: document.querySelector('.tab.active')?.textContent,
    })).catch(() => 'Renderer unavailable.'));
    app.exit(1);
  }));
});
require('../dist-electron/main.cjs');
