// Run with Electron after npm run build. All Git commands use temporary local repositories.
// Pass --git-view-switch to run just the docked and detached Status/History interaction checks.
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
process.env.PI_CODING_AGENT_DIR = join(profile, 'pi-agent');
process.env.PI_CODING_AGENT_SESSION_DIR = join(profile, 'pi-sessions');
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
async function checkDialogWidth(win, width) {
  assert.ok(await evaluate(win, width => Math.abs(document.querySelector('dialog[open]').getBoundingClientRect().width
    - Math.min(width, innerWidth - 32)) < 1, width), 'dialog fits its content width of ' + width);
}

async function checkSubmitStyle(win, label, enabled) {
  const selector = '.git-commit-button[aria-label="' + label + '"]';
  await until(() => has(win, selector + (enabled ? ':enabled' : ':disabled')), label + ' availability');
  const style = await evaluate(win, css => {
    const s = getComputedStyle(document.querySelector(css));
    return {weight:s.fontWeight, border:s.borderTopStyle, width:s.borderTopWidth,
      outlineColor:s.borderTopColor, fill:s.backgroundColor};
  }, selector);
  assert.equal(style.weight, '400');
  assert.equal(style.border, 'solid');
  assert.ok(parseFloat(style.width) > 0, label + ' reserves the border width');
  assert.equal(style.fill, style.outlineColor);
  assert.equal(style.fill === 'rgba(0, 0, 0, 0)', !enabled);
}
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
async function checkExecution(win, title, expected, closeLabel = 'Close') {
  const selector = 'dialog[aria-label="'+title+' output"]';
  await until(() => has(win, selector+' .git-execution-list[aria-busy="false"]'), title+' execution finished');
  const entries = await evaluate(win, css => [...document.querySelectorAll(css+' .git-execution-entry')].map(entry => ({
    command: entry.querySelector('code').textContent,
    status: entry.querySelector('[data-status]').textContent,
    time: entry.querySelector('time')?.dateTime,
    output: entry.querySelector('.git-command-output').innerText,
  })), selector);
  assert.deepEqual(entries.map(entry => entry.status), expected);
  assert.ok(entries.every(entry => entry.time && entry.command.startsWith('git ')));
  if (closeLabel === 'Close') await click(win, selector+' [aria-label="Close"]');
  else await click(win, selector+' button', closeLabel);
  return entries;
}
const chooseProject = async (win, name) => {
  await click(win, sidebar + ' .project-dropdown-trigger');
  await click(win, '[role=option]', name);
};

const viewCenter = (win,view) => evaluate(win, view => {
  const button = [...document.querySelectorAll('.git-view-switch button')].find(node => node.textContent === view);
  const box = button.getBoundingClientRect();
  return {x:box.left+box.width/2,y:box.top+box.height/2};
},view);

async function clickAt(mouse, point, clickCount) {
  for (const type of ['mousePressed','mouseReleased'])
    await mouse.sendCommand('Input.dispatchMouseEvent',{type,button:'left',clickCount,...point});
}

async function doubleClickView(win,view) {
  const mouse=win.webContents.debugger;
  mouse.attach();
  try {
    const point=await viewCenter(win,view);
    await clickAt(mouse,point,1);await clickAt(mouse,point,2);
  } finally {mouse.detach();}
}

async function checkViewSwitch(win) {
  const mouse=win.webContents.debugger;
  const visible=()=>evaluate(win,()=>[...document.querySelectorAll('.git-detail:not([hidden])')].map(p=>p.ariaLabel).join(','));
  mouse.attach();
  try {
    for(const [view,clicks,expected] of [
      ['Status',1,'Status'],['History',2,'Status,History'],['Status',2,'History'],
      ['Status',2,'Status,History'],['History',1,'History'],['History',2,''],
      ['Status',2,'Status'],['Status',2,''],['History',2,'History'],
      ['Status',1,'Status'],['History',2,'Status,History'],
    ]) {
      const point=await viewCenter(win,view);
      for(let count=1;count<=clicks;count++)await clickAt(mouse,point,count);
      await until(async()=>await visible()===expected,view+' with '+clicks+' click(s) displays '+expected);
      assert.equal(await evaluate(win,()=>[...document.querySelectorAll('.git-view-switch .active[aria-expanded="true"][aria-pressed="true"]')]
        .map(button=>button.textContent).join(',')),expected);
    }
    assert.deepEqual(await evaluate(win,()=>{
      const strip=document.querySelector('.git-panes');
      strip.style.maxWidth='625px';
      const widths=[...strip.querySelectorAll('.git-page,.git-detail')].map(pane=>pane.getBoundingClientRect().width);
      strip.scrollLeft=strip.scrollWidth;
      const result={widths,scrolls:strip.scrollLeft>0};
      strip.style.maxWidth='';strip.scrollLeft=0;
      return result;
    }),{widths:[250,250,250],scrolls:true},'narrow Git region keeps readable columns and scrolls horizontally');
    await click(win,'[aria-label="Hide History"]');
    assert.equal(await visible(),'Status');
  } finally {mouse.detach();}
}

async function checkDetailPanes(win, detached = false) {
  const view = name => click(win, '.git-view-switch button', name);
  const width = () => evaluate(win, () => document.querySelector('.git-detail:not([hidden])')?.getBoundingClientRect().width ?? 0);
  const statusWidth = await width();
  assert.ok(statusWidth >= 250);
  await until(() => has(win, '.git-status-group h3'), 'Status sections');
  assert.ok(await evaluate(win, detached => {
    const header=document.querySelector('.git-detail > header'),group=document.querySelector('.git-status-group');
    const center=node=>node.getBoundingClientRect().right-node.getBoundingClientRect().width/2;
    return Math.abs(header.querySelector('span').getBoundingClientRect().left-group.querySelector('h3').getBoundingClientRect().left)<1
      && (detached || Math.abs(center(header.querySelector('[aria-label="Hide Status"]'))-center(group.querySelector('header button:last-child')))<1);
  },detached), 'Status title and docked toolbar align with section content');
  await checkViewSwitch(win);
  await view('History');
  const historyWidth = await width();
  const separator = 'Resize Git History';
  const {x,y} = await evaluate(win, label => {
    const rect = document.querySelector('[aria-label="' + label + '"]').getBoundingClientRect();
    return {x:Math.round(rect.left + rect.width / 2),y:Math.round(rect.top + rect.height / 2)};
  }, separator);
  const endX = x + (detached ? -24 : 24);
  win.webContents.sendInputEvent({type:'mouseMove',x,y});
  win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,x,y});
  win.webContents.sendInputEvent({type:'mouseMove',modifiers:['leftButtonDown'],x:endX,y});
  win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:endX,y});
  await until(async () => Math.abs(await width() - historyWidth - 24) < 1, 'History resized');
  const resized = await width();
  await click(win, '.git-detail button[aria-label="Hide History"]');
  await until(async () => await width() === 0 && !(await has(win,'.git-view-switch button.active')), 'History closed');
  if (detached) assert.ok(await evaluate(win, () => Math.abs(document.querySelector('.git-page').getBoundingClientRect().width - innerWidth) < 1));
  await view('Status');
  assert.equal(await width(), statusWidth);
  await view('History');
  assert.equal(await width(), resized);
  await view('Status');
  await click(win, '.git-detail button[aria-label="Hide Status"]');
  await until(async () => await width() === 0 && !(await has(win,'.git-view-switch button.active')), 'Status closed');
}

async function checkViewSwitchWindows(win) {
  const checkWindow = async target => {
    await until(() => has(target,'.git-status-group h3'),'Git Status ready');
    await checkViewSwitch(target);
    await click(target,'.git-detail button[aria-label="Hide Status"]');
    await until(async () => !(await has(target,'.git-detail:not([hidden])')),'header Hide closes Status');
  };
  await evaluate(win,()=>localStorage.setItem('revu-git-preferences',JSON.stringify({detail:{view:'History',visible:true}})));
  await click(win,'.activity-button[aria-label="Git"]');
  await until(()=>has(win,'.git-detail[aria-label="History"]'),'restoring legacy History selection');
  await doubleClickView(win,'Status');
  await win.loadURL(win.webContents.getURL());
  await click(win,'.activity-button[aria-label="Git"]');
  await until(()=>has(win,'.git-detail[aria-label="Status"] + .git-detail[aria-label="History"]'),'both columns restored in order after reload');
  await click(win,'.git-view-switch button','Status');
  await checkWindow(win);
  await click(win,'.git-view-switch button','Status');
  await click(win,'[aria-label="Separate Git window"]');
  const detached = () => BrowserWindow.getAllWindows().find(other => other !== win && other.getTitle() === 'Git · Revu');
  await until(() => detached()?.isVisible(),'detached Git window');
  await until(() => has(detached(),'.git-status-group h3'),'detached Git Status');
  await checkDetailPanes(detached(),true);
}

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
  const filter = 'button[aria-label="Show automatic commands"]';
  assert.ok(await has(win, filter + '[aria-pressed="false"]'));
  assert.equal(await has(win, '.git-command-source'), false);
  await click(win, filter);
  assert.ok(await has(win, filter + '[aria-pressed="true"]'));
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
  await checkDetailPanes(win);
  const previousUnread = await contents(win, '.notification-badge');
  await click(win, 'button[aria-label="Fetch"]');
  await until(async () => /git fetch --all[\s\S]*Succeeded/.test(await contents(win, '.git-last-command')), 'last manual Fetch');
  await until(async () => (await contents(win, '.notification-toast.info')).includes('Fetch completed.'), 'manual Fetch notification');
  await checkExecution(win,'Fetch',['Succeeded']);
  assert.equal(await has(win, '.git-detail:not([hidden])'), false);
  const footerLayout = await evaluate(win, () => {
    const footer = document.querySelector('.git-command-footer');
    const button = footer.querySelector('.git-last-command');
    const contentRight = element => element.getBoundingClientRect().right - parseFloat(getComputedStyle(element).paddingRight);
    return {
      commandGap: contentRight(footer) - button.getBoundingClientRect().right,
      statusGap: contentRight(button) - button.querySelector('[data-status]').getBoundingClientRect().right,
      branchScrollbar: getComputedStyle(document.querySelector('.git-branch-pane'), '::-webkit-scrollbar').width,
      activityIcon: document.querySelector('.activity-button[aria-label="Git"] .app-icon').getBoundingClientRect().width,
    };
  });
  assert.ok(Math.abs(footerLayout.commandGap) < 1 && Math.abs(footerLayout.statusGap) < 1, 'last command and status fill the footer to the right');
  assert.equal(footerLayout.branchScrollbar, '6px');
  for (const selector of ['.project-tabs', '.tab-bar .tabs']) {
    assert.ok(await evaluate(win, css => {
      const tabs = document.querySelector(css);
      const scrollbar = getComputedStyle(tabs, '::-webkit-scrollbar');
      return getComputedStyle(tabs).scrollbarWidth === 'auto' && scrollbar.height === '6px' && scrollbar.width === '6px';
    }, selector), selector + ' uses the shared scrollbars');
  }
  assert.equal(footerLayout.activityIcon, 24);
  await click(win, '.git-last-command');
  await until(() => has(win, '.git-command-popover'), 'command output');
  await click(win, '[aria-label="Git Command History"]');
  assert.ok(await has(win, filter + '[aria-pressed="false"]'));
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-summary').length), 1);
  await click(win, filter);
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-summary').length), 3);
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-source').length), 2);
  await click(win, filter);
  assert.equal(await has(win, '.git-command-source'), false);
  await close(win);

  await click(win, '.activity-button[title="Notifications"]');
  await until(async () => !(await has(win, '.notification-toast.info')) &&
    (await contents(win, '.notification-item.info.read')).includes('Fetch completed.'), 'expired Fetch notification marked read');
  assert.equal(await contents(win, '.notification-badge'), previousUnread);
  await click(win, '[aria-label="Close notifications"]');

  await chooseProject(win, 'plain');
  await until(() => has(win, sidebar + ' .git-initialize'), 'initialization in the Git sidebar');
  assert.ok(await evaluate(win, () => {
    const logo=document.querySelector('.git-initialize img').getBoundingClientRect();
    const caption=document.querySelector('.git-initialize p').getBoundingClientRect();
    return Math.abs(logo.width-105)<1 && Math.abs(logo.height-45)<1 && Math.abs(caption.top-logo.bottom-22)<1;
  }), 'Git logo size and caption spacing');
  assert.equal(await has(win, '.git-detail'), false);
  await click(win, sidebar + ' button', 'git init .');
  await until(async () => (await contents(win, '.git-last-command')).includes('Succeeded'), 'repository initialized');
  assert.ok(await has(win, '.git-detail[aria-label="Status"]'));
  assert.equal(git(plain, 'rev-parse', '--is-inside-work-tree'), 'true');
  await click(win, sidebar + ' button[aria-label="Push"]');
  const addRemote='.git-push-no-remotes button';
  await until(async () => (await contents(win, addRemote))==='Add a remote in Git Settings to push.', 'empty Push body');
  assert.equal(await has(win, 'dialog .git-push-row, dialog footer'),false);
  await checkDialogWidth(win, 820);
  await click(win, addRemote);
  await until(() => has(win, 'dialog[aria-label="Settings"]'), 'empty Push links to Git Settings');
  await close(win);
  assert.equal(await has(win, 'dialog[aria-label="Push"]'),false);
  await click(win, sidebar + ' button[aria-label="Push"]');
  await click(win, addRemote);
  await until(() => has(win, 'input[aria-label="User name"]'), 'identity fields');
  await checkDialogWidth(win, 650);
  assert.ok(await evaluate(win, () => {
    const [name,email] = [...document.querySelectorAll('.git-identity-row input')].map(field => field.getBoundingClientRect());
    return name.left === email.left && name.width === email.width && document.querySelector('.git-save').disabled;
  }), 'identity inputs align and unchanged Save is disabled');
  await input(win, 'User name', 'Revu Fixture');
  assert.ok(await has(win, '.git-save:enabled'));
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
  await checkDetailPanes(detachedGit(), true);
  win.focus();
  await until(() => win.isFocused(), 'main window focused for settings input');
  await click(win, '.activity-button[aria-label="Settings"]');
  await click(win, '.settings-categories button', 'Git');
  assert.equal(await evaluate(win, () => document.querySelector('.settings-categories .active').previousElementSibling.textContent), 'Editor');
  await until(async () => (await timerCount()) === 1, 'detached Git has a periodic Fetch scheduled');
  await click(win, '[aria-label="Auto Fetch"] button', 'Off');
  await until(async () => (await timerCount()) === 0, 'turning off Auto Fetch cancels the timer while Git remains open');
  await input(win, 'Command history limit', '1');
  await evaluate(win,()=>document.querySelector('input[aria-label="Command history limit"]')
    .dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
  await click(win, '[aria-label="Merge all windows"]');
  await until(async () => !detachedGit() && await has(win, sidebar), 'Git docked back in main window');
  await click(win, '.activity-button[aria-label="File"]');
  await click(win, '.activity-button[aria-label="Git"]');
  await until(async () => (await contents(win, sidebar + ' .project-dropdown-trigger')) === 'plain', 're-entering Git retains its project');
  const allHidden = async () => !(await has(win,'.git-view-switch .active, .git-detail:not([hidden])'));
  await until(allHidden, 'detached Status stays hidden after docking and returning');
  await click(win, '.git-view-switch button', 'History');
  await click(win, '[aria-label="Hide History"]');
  await chooseProject(win, 'nested');
  await until(allHidden, 'new project inherits hidden panels');
  await click(win, '.activity-button[aria-label="Review"]');
  await click(win, '.activity-button[aria-label="Git"]');
  await until(allHidden, 'panels stay hidden after visiting Review');
  await click(win, '[aria-label="Git Command History"]');
  await until(async () => (await contents(win, dialog)).split('git fetch --all').length === 2, 'history limit applied to other repository');
  assert.equal((await contents(win, dialog)).includes('Auto'), false);
  await click(win, filter);
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-summary').length), 2);
  assert.equal(await evaluate(win, () => document.querySelectorAll('.git-command-source').length), 1);
  await close(win);
  await click(win, '.git-view-switch button', 'History');
  await chooseProject(win, 'plain');
  await click(win, '.activity-button[aria-label="Settings"]');
  await click(win, '.settings-categories button', 'Git');
  assert.equal(await has(win,'[aria-label="Follow Active Project"]'),false);
  await click(win, '.activity-button[aria-label="Git"]');
  await until(async () => (await contents(win, sidebar + ' .project-dropdown-trigger')) === 'plain', 'manual project retained after Settings');
  await until(() => has(win, '.git-detail[aria-label="History"]:not([hidden])'), 'open History persists across project and page changes');
  await click(win, '[aria-label="Hide History"]');
  await win.loadURL(win.webContents.getURL());
  await click(win, '.activity-button[aria-label="Git"]');
  await until(allHidden, 'hidden panels restored after reloading the app');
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
  await checkSubmitStyle(win,'Commit',false);
  const listHeight=()=>evaluate(win,css=>document.querySelector(css).getBoundingClientRect().height,staged);
  const emptyHeight=await listHeight();
  writeFileSync(join(plain, 'extra.txt'), 'untracked file\n');
  await click(win, working + ' button[aria-label="Clear"]');
  assert.equal(await contents(win, '.git-action-preview'), 'git clean -fd');
  assert.ok(await has(win, 'dialog label[title="Requires an initial commit."] input:disabled'));
  await close(win);
  await click(win, working + ' button[aria-label="Stage ' + file + '"]');
  await until(() => has(win, staged + fileButton), 'file staged from working directory');
  assert.equal(await listHeight(),emptyHeight);
  const listHeights=await evaluate(win,()=>[...document.querySelectorAll('.git-file-list')].map(list=>list.clientHeight));
  assert.ok(listHeights.length===2 && listHeights.every(height=>height>=84) && Math.abs(listHeights[0]-listHeights[1])<=1,
    'both file lists share the available space and fit at least three rows (got '+listHeights.join(', ')+')');
  writeFileSync(join(plain, file), 'working version\n');
  await until(() => has(win, working + fileButton), 'staged file with a further working change');
  assert.ok(await has(win, staged + fileButton));
  await click(win, staged + fileButton);
  await until(async () => (await contents(win, '.git-staged-bubble')).includes('index version'), 'staged diff shows index contents');
  assert.equal((await contents(win, '.git-staged-bubble')).includes('working version'), false);
  await click(win, '.git-staged-bubble button[aria-label="View File"]');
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
  await checkSubmitStyle(win,'Commit',true);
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

// Read the real composer's structured selection in memory. The fixture sends
// no prompt to Pi and preserves the desktop clipboard.
async function lastCitation(win, predicate) {
  let snapshot;
  await until(async()=> {
    snapshot=await evaluate(win,()=>{
      const composer=document.querySelector('.citation-composer');
      if(!composer?.querySelector('.cite-chip'))return null;
      const selection=document.getSelection();
      const saved=selection.rangeCount?selection.getRangeAt(0).cloneRange():null;
      const range=document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();selection.addRange(range);
      try{
        const data=new DataTransfer();
        composer.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:data}));
        const structured=data.getData('application/x-revu-citations+json');
        return structured?JSON.parse(structured).items.at(-1):null;
      }finally{selection.removeAllRanges();if(saved)selection.addRange(saved);}
    });
    return snapshot&&predicate(snapshot);
  },'matching chunk snapshot in Chat');
  return snapshot;
}

async function closeCitationChat(win) {
  await click(win,'.activity-button[aria-label="Chat"][aria-pressed="true"]');
}

async function checkChunks(win) {
  const file = 'chunk-sample.txt';
  const fixture = (first, last) => [
    'header', first + '_A', first + '_B',
    'context1', 'context2', 'context3', 'context4', 'context5', 'context6', 'context7', 'context8',
    last + '_A', last + '_B', 'footer', '',
  ].join('\n');
  const base = fixture('oldFirst', 'oldLast');
  const saved = fixture('newFirst', 'newLast');
  const filePath = join(plain, file);
  const indexText = () => execFileSync('git', ['show', ':' + file], {cwd:plain, encoding:'utf8', windowsHide:true});
  const assertVersions = expected => {
    assert.equal(indexText(), expected, 'only the selected chunk changes in the index');
    assert.equal(readFileSync(filePath, 'utf8'), saved, 'chunk operations preserve the saved working file');
  };
  const workingFile = '[aria-label="Working Directory"] button.git-status-file[aria-label="' + file + '"]';
  const stagedFile = '[aria-label="Staging Area"] button.git-status-file[aria-label="' + file + '"]';
  const editorZones = '.main .inline-review[data-chunk-id]';
  const previewZones = '.main .inline-review[data-staged-chunk]';
  const bubbleChunks = '[aria-label="Staged diff"] [data-staged-chunk]';
  const confirm = '[aria-label="Stage this chunk?"]';
  const count = (selector, length) => evaluate(win, (css, expected) => document.querySelectorAll(css).length === expected, selector, length);
  const pressChunkButton = (selector, index, name) => until(() => evaluate(win, (css, i, text) => {
    const zone = document.querySelectorAll(css)[i];
    const button = [...zone?.querySelectorAll('button') ?? []].find(item => item.textContent.trim() === text);
    if (!button || button.disabled) return false;
    button.click();
    return true;
  }, selector, index, name), name + ' on chunk ' + (index + 1));

  // Move the real pointer onto added code in Monaco, away from its action bar.
  async function hoverLine(text) {
    const findLine = () => evaluate(win, value => {
      const line = [...document.querySelectorAll('.main .view-lines .view-line')].find(item => item.textContent.includes(value));
      if (!line) return null;
      const rect = line.getBoundingClientRect();
      const x = Math.round(rect.left + 8), y = Math.round(rect.top + rect.height / 2);
      return line.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
    }, text);
    await until(findLine, 'visible editor line ' + text);
    win.webContents.sendInputEvent({type:'mouseMove', ...await findLine()});
  }
  const exposedStage = () => evaluate(win, () => [...document.querySelectorAll('.main .chunk-stage-button')].some(button => {
    const rect = button.getBoundingClientRect();
    return !button.disabled && button.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
      button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }));

  git(plain, 'config', '--local', 'core.autocrlf', 'false');
  writeFileSync(filePath, base);
  git(plain, 'add', '--', file);
  git(plain, 'commit', '-q', '-m', 'Two chunk fixture');
  writeFileSync(filePath, saved);
  await click(win, '.activity-button[aria-label="Git"]');
  await chooseProject(win, 'plain');
  await click(win, workingFile);
  await until(() => count(editorZones, 2), 'two working changes');
  win.webContents.sendInputEvent({type:'mouseMove', x:20, y:50});
  await until(async () => !await exposedStage(), 'chunk actions hidden away from changed code');
  await hoverLine('newFirst_A');
  await until(exposedStage, 'hovering actual changed code reveals the Stage action');
  assert.ok(await evaluate(win,()=>[...document.querySelectorAll('.chunk-cite-button')].some(button=>
    button.checkVisibility({opacityProperty:true,visibilityProperty:true})&&!button.disabled)));
  await pressChunkButton(editorZones,0,'Cite');
  const pending=await lastCitation(win,s=>s.customType==='cite_diff'&&s.reviewState==='pending');
  assert.equal(pending.before.text,'oldFirst_A\noldFirst_B\n');
  assert.equal(pending.after.text,'newFirst_A\nnewFirst_B\n');
  assert.deepEqual([pending.startLine,pending.endLine],[2,3]);
  await closeCitationChat(win);
  await pressChunkButton(editorZones, 0, 'Accept');
  await until(async () => (await contents(win, editorZones)).includes('Accepted'), 'accepted chunk retains its review status');
  await pressChunkButton(editorZones,0,'Cite');
  await lastCitation(win,s=>s.reviewState==='accepted');
  await click(win,'.citation-composer .cite-chip [aria-label="Go to"]:enabled');
  await until(()=>has(win,editorZones+'.active'),'Go to reveals the matching working chunk');
  await closeCitationChat(win);
  await click(win,'.activity-button[aria-label="Git"]');
  await pressChunkButton(editorZones, 1, 'Reject');
  await until(() => evaluate(win, css => {
    const zones = document.querySelectorAll(css);
    const acceptedStage = [...zones[0]?.querySelectorAll('button') ?? []].find(item => item.textContent === 'Stage');
    const rejected = zones[1];
    return acceptedStage?.disabled && rejected?.textContent.includes('Rejected') &&
      ![...rejected.querySelectorAll('button')].some(item => item.textContent === 'Stage');
  }, editorZones), 'unsaved file disables Stage and rejected chunk offers no Stage');
  assert.ok(await count(editorZones+' .chunk-cite-button:disabled',2));
  assertVersions(base);
  await click(win,'button[aria-label="Save All"]');
  await until(()=>count(editorZones+' .chunk-cite-button:enabled',2),'saved rejection can be cited');
  await pressChunkButton(editorZones,1,'Cite');
  const rejected=await lastCitation(win,s=>s.reviewState==='rejected');
  assert.deepEqual([rejected.before.text,rejected.after.text],['oldLast_A\noldLast_B\n','newLast_A\nnewLast_B\n']);
  await closeCitationChat(win);
  await pressChunkButton(editorZones, 1, 'Undo');
  await click(win,'button[aria-label="Save All"]');
  await hoverLine('newFirst_A');
  await pressChunkButton(editorZones, 0, 'Stage');
  await click(win, confirm + ' button', 'Cancel');
  assertVersions(base);
  await pressChunkButton(editorZones, 0, 'Stage');
  await click(win, confirm + ' button', 'Stage');
  await until(() => indexText() === fixture('newFirst', 'oldLast'), 'first complete change staged by itself');
  assertVersions(fixture('newFirst', 'oldLast'));
  await until(() => count(editorZones + ' .chunk-stage-button:enabled', 1), 'remaining saved change is ready');
  await hoverLine('newLast_A');
  await until(exposedStage, 'Stage exposed on second change');
  await click(win, editorZones + ' .chunk-stage-button:enabled');
  await click(win, confirm + ' button', 'Stage');
  await until(() => indexText() === saved, 'both changes staged');
  assertVersions(saved);

  await click(win, stagedFile);
  await until(() => count(bubbleChunks, 2), 'two distinct staged chunks in bubble');
  const stagedGap = '[aria-label="Staged diff"] button.git-code-gap';
  assert.ok(!(await contents(win, '[aria-label="Staged diff"]')).includes('context4'));
  await click(win, stagedGap);
  await until(async () => !await has(win, stagedGap), 'short gap between staged chunks fully expanded');
  assert.deepEqual(await evaluate(win, () => [...document.querySelectorAll('[aria-label="Staged diff"] .context code')]
    .map(line => line.textContent)), ['header', 'context1', 'context2', 'context3', 'context4', 'context5', 'context6', 'context7', 'context8', 'footer']);
  await click(win, '[aria-label="Staged diff"] button[aria-label="View File"]');
  await until(() => count(previewZones, 2), 'two staged chunks in the full file');
  assert.deepEqual(await evaluate(win, css => [...document.querySelector(css).querySelectorAll('button')].map(b => b.textContent.trim()), previewZones),
    ['Unstage', 'Prev', 'Next']);
  await pressChunkButton(previewZones, 0, 'Next');
  await until(() => evaluate(win, css => document.querySelectorAll(css)[1]?.classList.contains('active'), previewZones), 'Next navigates to second chunk');
  await pressChunkButton(previewZones, 1, 'Prev');
  await until(() => evaluate(win, css => document.querySelector(css)?.classList.contains('active'), previewZones), 'Prev navigates to first chunk');
  await pressChunkButton(previewZones, 0, 'Unstage');
  await until(() => indexText() === fixture('oldFirst', 'newLast'), 'first chunk unstaged in virtual tab');
  assertVersions(fixture('oldFirst', 'newLast'));
  await until(() => count(previewZones, 1), 'virtual preview updates after unstaging');
  await click(win, stagedFile);
  await until(() => count(bubbleChunks, 1), 'remaining staged chunk in bubble');
  await pressChunkButton(bubbleChunks, 0, 'Unstage');
  await until(() => indexText() === base, 'last chunk unstaged in bubble');
  assertVersions(base);
  await until(async () => !await has(win, stagedFile) && await has(win, workingFile) &&
    await count(previewZones, 0), 'lists and open virtual tab agree after last unstage');

  await click(win, workingFile);
  await until(() => count(editorZones, 2), 'working chunks available after unstaging');
  await pressChunkButton(editorZones, 0, 'Stage');
  await until(() => has(win, confirm), 'stage confirmation opened for original contents');
  const changedDuringConfirmation = fixture('changedAgain', 'newLast');
  writeFileSync(filePath, changedDuringConfirmation);
  await click(win, confirm + ' button', 'Stage');
  await until(async () => !await has(win, confirm) && (await contents(win, '.main .view-lines')).includes('changedAgain_A'),
    'confirming an outdated preview refreshes the working file');
  assert.equal(indexText(), base);
  assert.equal(readFileSync(filePath, 'utf8'), changedDuringConfirmation);

  unlinkSync(filePath);
  await click(win, workingFile);
  await until(async () => await count(editorZones, 1) && (await contents(win, editorZones + ' .review-state')) === 'Delete', 'whole-file deletion');
  await pressChunkButton(editorZones,0,'Cite');
  const deleted=await lastCitation(win,s=>s.customType==='cite_diff'&&s.kind==='delete');
  assert.equal(deleted.before.text,base);
  assert.equal(deleted.after.lineCount,0);
  assert.ok(await evaluate(win,()=>[...document.querySelectorAll('.citation-composer .cite-chip')].at(-1)
    .querySelector('[aria-label="Go to"]').disabled),'Go to is disabled for the deleted file');
  await closeCitationChat(win);
  await pressChunkButton(editorZones, 0, 'Stage');
  await click(win, confirm + ' button', 'Stage');
  await until(() => git(plain, 'ls-files', '--', file) === '', 'staged deletion removes the index entry');
  await click(win, stagedFile);
  await click(win, '[aria-label="Staged diff"] button[aria-label="View File"]');
  await until(async () => await count(previewZones, 1) && (await contents(win, '.main .view-lines')).includes('oldFirst_A'),
    'deleted file preview uses the complete pre-deletion file');
  await pressChunkButton(previewZones, 0, 'Unstage');
  await until(() => git(plain, 'ls-files', '--', file) === file, 'unstaged deletion restores the index entry');
  assert.equal(indexText(), base);
  assert.equal(existsSync(filePath), false);

  const empty = 'empty-chunk.txt';
  writeFileSync(join(plain, empty), '');
  await click(win, '[aria-label="Working Directory"] button.git-status-file[aria-label="' + empty + '"]');
  await until(async () => await count(editorZones, 1) && (await contents(win, editorZones + ' .review-state')) === 'Add', 'whole-file empty addition');
  await pressChunkButton(editorZones, 0, 'Stage');
  await click(win, confirm + ' button', 'Stage');
  await until(() => git(plain, 'ls-files', '--', empty) === empty, 'empty addition creates an index entry');
  await click(win, '[aria-label="Staging Area"] button.git-status-file[aria-label="' + empty + '"]');
  await pressChunkButton(bubbleChunks, 0, 'Unstage');
  await until(() => git(plain, 'ls-files', '--', empty) === '', 'empty addition unstaged');
  assert.equal(readFileSync(join(plain, empty), 'utf8'), '');
}

async function checkBranchesAndPush(win) {
  const original = git(plain, 'branch', '--show-current');
  const published = 'release-publish';
  const localRow = name => 'section[aria-label="Local"] [data-branch="' + name + '"]';
  const pinned = 'section[aria-label="Pinned"]';
  const pushDialog = 'dialog[aria-label="Push"]';
  const pushRow = name => pushDialog + ' [data-push-branch="' + name + '"]';
  const menu = async (selector, action) => {
    await until(() => evaluate(win, css => {
      const row = document.querySelector(css);
      if (!row) return false;
      row.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, clientX:80, clientY:160}));
      return true;
    }, selector), 'context menu for ' + selector);
    await click(win, '[role="menuitem"]', action);
  };
  const execute = () => click(win, 'dialog button', 'Execute');
  async function checkCountColumns(rowSelector, countSelector) {
    const positions = await evaluate(win, (rowSelector, countSelector) => {
      const cells = [...document.querySelectorAll(rowSelector)].map(row => [...row.querySelectorAll(countSelector)])
        .filter(counts => counts.length === 2);
      const saved = cells.map(counts => counts.map(cell => cell.lastChild.textContent));
      try {
        // Exercise different digit widths without changing repository history.
        cells.forEach(([pull, push], index) => {
          pull.lastChild.textContent = index === 0 ? '120' : '-';
          push.lastChild.textContent = index === 1 ? '9876' : '1';
        });
        return cells.map(counts => counts.flatMap(cell => {
          const value = document.createRange();
          value.selectNodeContents(cell.lastChild);
          return [cell.firstElementChild.getBoundingClientRect().left, value.getBoundingClientRect().right];
        }));
      } finally {
        cells.forEach((counts, row) => counts.forEach((cell, column) => { cell.lastChild.textContent = saved[row][column]; }));
      }
    }, rowSelector, countSelector);
    assert.ok(positions.length >= 2, 'at least two rows provide comparison counts');
    for (const row of positions) {
      assert.ok(row.every((x, i) => Math.abs(x - positions[0][i]) <= 1), 'count icon left edges and value right edges align');
      assert.ok(row[0] < row[1] && row[1] < row[2] && row[2] < row[3], 'each direction has room for its count');
    }
  }
  await click(win, '[aria-label="Git view"] button', 'History');
  await click(win, '.git-detail button[aria-label="Hide History"]');
  await menu(localRow(original), 'Checkout');
  const nameField='input[aria-label="New branch name"]';
  await until(() => has(win,nameField), 'editable branch name');
  const initialWidth=await evaluate(win,css=>{
    const field=document.querySelector(css);
    const command=field.parentElement;
    const [prefix,source]=command.querySelectorAll('code');
    const gap=parseFloat(getComputedStyle(command).columnGap);
    const remaining=command.clientWidth-prefix.offsetWidth-source.offsetWidth-2*gap;
    if(Math.abs(field.offsetWidth-remaining)>2)throw new Error('Checkout input should fill the remaining command width');
    return field.offsetWidth;
  },nameField);
  await input(win,'New branch name','a'.repeat(80));
  assert.ok(await evaluate(win,(css,width)=>{
    const field=document.querySelector(css);
    return field.offsetWidth===width && field.scrollWidth>field.clientWidth && field.parentElement.scrollWidth===field.parentElement.clientWidth;
  },nameField,initialWidth),'long names scroll inside the input without widening the command');
  assert.ok(await evaluate(win,css=>{
    const field=document.querySelector(css);
    const command=field.parentElement,source=field.nextElementSibling;
    const original=source.textContent;
    try {
      source.textContent='feature/'+'long-source-'.repeat(12);
      // Chromium includes the horizontal scrollbar in a fieldset's clientHeight.
      return command.scrollHeight===field.offsetHeight && command.scrollWidth>command.clientWidth;
    } finally {source.textContent=original;}
  },nameField),'a long checkout source stays on one horizontally scrollable line');
  assert.ok(await evaluate(win,()=>{
    const style=getComputedStyle(document.querySelector('.git-branch-command'));
    return style.backgroundColor==='rgba(0, 0, 0, 0)' && style.borderTopWidth==='0px' && style.paddingLeft==='0px';
  }), 'Checkout command has no enclosing box');
  await input(win, 'New branch name', 'release-draft');
  await checkDialogWidth(win, 560);
  await execute();
  await until(async () => await has(win, '.git-detail[aria-label="Status"]') && await has(win, localRow('release-draft')), 'Checkout updates Status');
  await menu(localRow('release-draft'), 'Pin');
  await until(() => has(win, pinned + ' [data-branch="release-draft"]'), 'repository pin');
  await menu(localRow('release-draft'), 'Rename');
  await input(win, 'New branch name', published);
  await execute();
  await until(() => has(win, pinned + ' [data-branch="' + published + '"]'), 'renamed pin');
  await checkCountColumns('.git-branch-row', '.git-branch-count');

  await menu(localRow(original), 'Push');
  await until(() => has(win, pushRow(published)), 'shared Push dialog');
  const selected = (name, toggle) => evaluate(win, (row, toggle) =>
    document.querySelector(row + ' [role="switch"][aria-label="' + toggle + '"]')?.getAttribute('aria-checked'),
    pushRow(name), toggle);
  assert.equal(await selected(published, 'Push'), 'true');
  assert.equal(await selected(original, 'Push'), 'false');
  assert.equal(await evaluate(win, row => document.querySelector(row + ' input').value, pushRow(published)), published);
  assert.equal(await evaluate(win, row => getComputedStyle(document.querySelector(row+' select'),'::picker(select)').appearance, pushRow(published)), 'base-select');
  assert.ok(await evaluate(win,row=>{
    const command=document.querySelector(row+' .git-push-command'),input=command.querySelector('input');
    const list=document.querySelector('.git-push-list');
    return getComputedStyle(command.querySelector('select'),'::picker-icon').maskImage!=='none'
      && getComputedStyle(input).fieldSizing==='content'
      && getComputedStyle(list).gridTemplateColumns.split(' ').length===4;
  },pushRow(published)), 'untracked branches have compact inputs, the custom arrow and no Force column');
  await execute();
  const [publishedOutput] = await checkExecution(win,'Push',['Succeeded']);
  assert.ok(publishedOutput.output.includes(published),'Push shows output from the selected branch');
  await until(async () => !await has(win, pushDialog), 'first publish finishes');
  const localSha = git(plain, 'rev-parse', 'HEAD');
  assert.equal(git(remote, 'rev-parse', 'refs/heads/' + published), localSha);
  assert.equal(git(plain, 'rev-parse', '--symbolic-full-name', '@{upstream}'), 'refs/remotes/backup/' + published);

  await click(win, sidebar + ' button[aria-label="Push"]');
  const forceSwitch = pushRow(published) + ' [role="switch"][aria-label="Force"]';
  await until(() => has(win, forceSwitch), 'tracked branch offers Force');
  assert.equal(await has(win, pushRow(original) + ' [aria-label="Force"]'), false);
  const pushPositions = () => evaluate(win, () => [...document.querySelectorAll('.git-push-row')].map(row =>
    row.querySelector('[aria-label="Push"]').getBoundingClientRect().left));
  const switchColumns = await pushPositions();
  assert.ok(switchColumns.every(x => x === switchColumns[0]), 'Push stays aligned when Force is unavailable');
  await checkCountColumns('.git-push-row', '.git-push-count');
  await click(win, forceSwitch);
  const preview = pushRow(published) + ' .git-push-command';
  await until(async () => (await contents(win, preview)) === `git push --force-with-lease=${published}:${localSha} backup ${published}:${published}`, 'short branch names and the confirmed lease');
  assert.equal(await evaluate(win, css=>document.querySelector(css).title,preview),
    `git push --force-with-lease=refs/heads/${published}:${localSha} backup refs/heads/${published}:refs/heads/${published}`);
  const leaseColumns = await pushPositions();
  assert.equal(leaseColumns.length, switchColumns.length);
  assert.ok(leaseColumns.every((x, i) => Math.abs(x - switchColumns[i]) < 0.5), 'displaying a lease preserves switch columns');
  const compact = await evaluate(win, css => {
    const dialog = document.querySelector(css);
    const previousWidth = dialog.style.width;
    try {
      dialog.style.width = '320px';
      const list = dialog.querySelector('.git-push-list');
      const switches = [...list.querySelectorAll('[role="switch"]')];
      const push = switches.filter(control => control.getAttribute('aria-label') === 'Push');
      return list.scrollWidth <= list.clientWidth && push.every(control =>
        control.getBoundingClientRect().left === push[0].getBoundingClientRect().left) && switches.every(control => {
        const track = control.getBoundingClientRect();
        const segment = control.lastElementChild.getBoundingClientRect();
        const topInset = segment.top - track.top, bottomInset = track.bottom - segment.bottom;
        return Math.abs(track.height - 24) < 0.5 && Math.abs(topInset - 3) < 0.5 && Math.abs(topInset - bottomInset) < 0.5;
      });
    } finally { dialog.style.width = previousWidth; }
  }, pushDialog);
  assert.ok(compact, 'narrow Push dialog keeps aligned controls and centered 24px switches');
  const intervening = git(remote, 'rev-parse', 'main');
  assert.notEqual(localSha, intervening);
  git(remote, 'update-ref', 'refs/heads/' + published, intervening);
  // A background fetch may move the tracking ref while the dialog still shows the original lease.
  git(plain, 'fetch', 'backup');
  await execute();
  await checkExecution(win,'Push',['Failed']);
  await until(async () => (await contents(win, pushRow(published))).includes(`Remote branch changed from ${localSha.slice(0,7)} to ${intervening.slice(0,7)}. Review before retrying.`), 'stale force lease stops the push');
  assert.equal(git(remote, 'rev-parse', 'refs/heads/' + published), intervening);
  assert.equal(await selected(published, 'Push'), 'true');
  await execute();
  await checkExecution(win,'Push',['Succeeded']);
  await until(async () => !await has(win, pushDialog), 'retry with reviewed lease');
  assert.equal(git(remote, 'rev-parse', 'refs/heads/' + published), localSha);

  // The original branch is listed first. Reject that row, then prove that the
  // following row really ran and that retry sends only the still-selected row.
  await click(win, sidebar + ' button[aria-label="Push"]');
  await click(win, pushRow(original) + ' [role="switch"][aria-label="Push"]');
  const destination = pushRow(original) + ' input[aria-label="Remote branch"]';
  const setDestination = value => evaluate(win, (css, value) => {
    const field = document.querySelector(css);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  }, destination, value);
  await setDestination('main');
  assert.ok(await evaluate(win,()=>{
    const selected=[...document.querySelectorAll('.git-push-row')].filter(row=>
      row.querySelector('[aria-label="Push"][aria-checked="true"]'));
    return selected.length===2 && document.querySelector('dialog footer .agent-primary').title===
      selected.map(row=>row.querySelector('.git-push-command').title).join('\n');
  }),'Execute previews both full Push commands in order');
  await execute();
  const batch = await checkExecution(win,'Push',['Failed','Succeeded']);
  assert.ok(batch[0].command.includes('refs/heads/'+original+':refs/heads/main'));
  assert.ok(batch[1].command.includes('refs/heads/'+published));
  await until(() => has(win, pushRow(original) + ' [role="alert"]'), 'failed row shows the remote rejection');
  assert.equal(await selected(original, 'Push'), 'true');
  assert.equal(await selected(published, 'Push'), 'false');
  const lastManual = () => contents(win, '.git-last-command');
  await until(async () => (await lastManual()).includes('refs/heads/' + published + 'Succeeded'), 'successful later row is the most recent manual command');
  await setDestination('retry-publication');
  const hook = join(plain,'.git','hooks','pre-push');
  const release = join(plain,'.git','release-test-push');
  writeFileSync(hook,'#!/bin/sh\necho "Waiting for local check" >&2\nwhile ! test -f .git/release-test-push; do sleep 0.1; done\n',{mode:0o755});
  try {
    await execute();
    const running = 'dialog[aria-label="Push output"]';
    await until(async () => await has(win,running+' [data-status="Running"]') &&
      (await contents(win,running+' .git-command-output')).includes('Waiting for local check'), 'live output before Push finishes');
    await click(win,running+' [aria-label="Close"]');
    await until(async () => !await has(win,'dialog[open]'),'running Push can be dismissed');
  } finally {
    writeFileSync(release,'');
  }
  await until(async () => (await lastManual()).includes('refs/heads/retry-publicationSucceeded'), 'retry has its own command result');
  assert.equal(git(remote, 'rev-parse', 'refs/heads/retry-publication'), git(plain, 'rev-parse', 'refs/heads/' + original));
  unlinkSync(hook);
  unlinkSync(release);
}

async function checkIntegrations(win) {
  // This fixture is local to the isolated Electron profile. Preserve earlier
  // test results in a commit before creating the two diverging branches.
  if (git(plain,'status','--porcelain')) {
    git(plain,'add','-A'); git(plain,'commit','-qm','State after previous checks');
  }
  const mine='phase-five-main', theirs='phase-five-incoming', replay='phase-five-replay';
  const first='conflict-example.ts', second='conflict-other.ts';
  const context=Array.from({length:12},(_,i)=>'// context '+i);
  const contentsOf=(a,b)=>['// begin',...a,...context,...b,'// end',''].join('\n');
  const writeSide=side=>{
    writeFileSync(join(plain,first),contentsOf([side+'First();'],[side+'Last();']));
    writeFileSync(join(plain,second),side+'Other();\n');
    git(plain,'add','--',first,second); git(plain,'commit','-qm',side+' changes');
  };
  git(plain,'switch','-qc',mine);git(plain,'config','merge.conflictStyle','diff3');git(plain,'config','rerere.enabled','false');
  writeSide('base');git(plain,'switch','-qc',theirs);writeSide('incoming');
  const incomingHead=git(plain,'rev-parse','HEAD');
  git(plain,'switch','-q',mine);writeSide('current');
  const oursHead=git(plain,'rev-parse','HEAD');git(plain,'branch',replay);
  const conflictGroup='section[aria-label="Conflicts"]';
  const fileRow=name=>conflictGroup+' button[aria-label="'+name+'"]';
  const stage=name=>conflictGroup+' button[aria-label="Stage '+name+'"]';
  const setView=name=>click(win,'[aria-label="Git view"] button',name);
  const read=name=>readFileSync(join(plain,name),'utf8');
  const zones='.main [data-conflict-state]';
  const count=(state,n)=>until(()=>evaluate(win,(css,n)=>document.querySelectorAll(css).length===n,
    zones+'[data-conflict-state="'+state+'"]',n),n+' '+state+' conflict blocks');
  const choose=(state,label)=>click(win,zones+'[data-conflict-state="'+state+'"] button',label);
  const save=()=>click(win,'button[aria-label="Save All"]');
  const stageFile=async name=>{
    await click(win,stage(name));await until(async()=>!await has(win,fileRow(name)),name+' marked resolved');
  };
  const integrate=async action=>{
    const row='section[aria-label="Local"] button[data-branch="'+theirs+'"]';
    await until(()=>has(win,row),theirs+' in branch tree');
    await evaluate(win,css=>document.querySelector(css).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:90,clientY:130})),row);
    await click(win,'[role="menuitem"]',action);
    await click(win,'dialog[aria-label="'+action+'"] button','Execute');
    const [entry] = await checkExecution(win,action,['Conflict'],'Open Status');
    assert.match(entry.output,/CONFLICT/);
    await until(async()=>!await has(win,'dialog[open]')&&await has(win,fileRow(first)),action+' switched to conflicted Status');
    assert.ok((await contents(win,'.git-last-command')).includes('Conflict'));
  };

  await setView('History');
  await click(win, '.git-detail button[aria-label="Hide History"]');
  await integrate('Merge');
  assert.ok(await has(win,fileRow(second)));
  await click(win,'button[aria-label="Abort Merge"]');
  await click(win,'dialog button','Execute');
  await until(async()=>!await has(win,conflictGroup)&&await has(win,'.git-detail[aria-label="Status"]'),'Abort remains in Status');
  assert.equal(git(plain,'rev-parse','HEAD'),oursHead);
  assert.equal(read(first),contentsOf(['currentFirst();'],['currentLast();']));

  await doubleClickView(win,'History');
  await integrate('Merge');
  assert.ok(await has(win,'.git-detail[aria-label="Status"] + .git-detail[aria-label="History"]'),'Merge conflict preserves both columns');
  await click(win,fileRow(first));await count('pending',2);
  await until(()=>has(win,'.conflict-section-base'),'base section decoration in the conflict editor');
  await until(()=>evaluate(win,()=>!!document.querySelector('textarea[aria-label="Commit message"]')?.value.trim()),'merge message populated');
  await evaluate(win,()=>{
    const field=document.querySelector('textarea[aria-label="Commit message"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'Resolve conflicts in Revu');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  const original=read(first);
  await choose('pending','Cite');
  const conflict=await lastCitation(win,s=>s.customType==='cite_conflict'&&!s.choice);
  assert.deepEqual([conflict.startLine,conflict.endLine],[2,8]);
  assert.deepEqual([conflict.current.text,conflict.base.text,conflict.incoming.text],['currentFirst();\n','baseFirst();\n','incomingFirst();\n']);
  await closeCitationChat(win);
  await choose('pending','Next');await choose('pending','Prev');
  await choose('pending','Current');await count('resolved',1);
  assert.equal(await evaluate(win,()=>document.querySelectorAll('.conflict-zone .chunk-cite-button:disabled').length),2);
  assert.equal(read(first),original,'resolution is initially only in the editor');
  await until(()=>has(win,stage(first)+':disabled'),'unsaved conflict resolution cannot be staged');
  await choose('pending','Incoming');await count('resolved',2);await save();
  const chosen=contentsOf(['currentFirst();'],['incomingLast();']);
  await until(()=>read(first)===chosen,'both choices saved');
  await count('resolved',2);
  // A manually edited result still has an Undo that restores its full original block.
  writeFileSync(join(plain,first),chosen.replace('currentFirst','manualFirst'));
  await until(async()=>(await contents(win,'.main .view-lines')).includes('manualFirst'),'manual change loaded in Editor');
  await choose('resolved','Cite');
  const resolution=await lastCitation(win,s=>s.customType==='cite_conflict'&&s.choice==='current');
  assert.deepEqual(resolution.current,conflict.current);
  assert.deepEqual([resolution.startLine,resolution.endLine,resolution.result],[2,2,'manualFirst();\n']);
  await closeCitationChat(win);
  await choose('resolved','Undo');await count('pending',1);await count('resolved',1);
  await save();
  await until(()=>read(first).includes('<<<<<<<')&&read(first).includes('|||||||')&&read(first).includes('incomingLast();'),'Undo restored diff3 markers');
  await choose('pending','Both');await count('resolved',2);await save();
  const merged=contentsOf(['currentFirst();','incomingFirst();'],['incomingLast();']);
  await until(()=>read(first)===merged,'Both preserves Current then Incoming');
  await stageFile(first);await count('resolved',0);
  await click(win,fileRow(second));await count('pending',1);await choose('pending','Incoming');await save();await stageFile(second);
  assert.equal(await evaluate(win,()=>document.querySelector('textarea[aria-label="Commit message"]').value),'Resolve conflicts in Revu',
    'the edited merge message survives resolving and staging both files');
  await click(win,'button[aria-label="Commit"]');
  await until(async()=>{
    const head=git(plain,'rev-parse','HEAD');
    return head!==oursHead && await has(win,'.git-commit-row[aria-selected="true"][data-sha="'+head+'"]');
  },'merge commit selected in History');
  assert.ok(await has(win,'.git-detail[aria-label="Status"] + .git-detail[aria-label="History"]'),'commit keeps both columns visible');
  await setView('History');
  assert.equal(git(plain,'show','-s','--format=%P','HEAD'),oursHead+' '+incomingHead);
  assert.equal(git(plain,'show','-s','--format=%s','HEAD'),'Resolve conflicts in Revu');
  assert.equal(git(plain,'show','HEAD:'+first),merged.trimEnd());

  git(plain,'switch','-q',replay);await integrate('Rebase');
  assert.ok(await has(win,'button[aria-label="Continue"]:disabled'));
  await checkSubmitStyle(win,'Continue',false);
  await click(win,fileRow(first));await count('pending',2);await choose('pending','Both');await choose('pending','Both');await save();await stageFile(first);
  await click(win,fileRow(second));await count('pending',1);await choose('pending','Incoming');await save();await stageFile(second);
  await checkSubmitStyle(win,'Continue',true);
  await click(win,'button[aria-label="Continue"]');
  await until(()=>has(win,'.git-detail[aria-label="History"]'),'completed rebase switches to History');
  assert.equal(git(plain,'branch','--show-current'),replay);
  assert.equal(git(plain,'rev-parse','HEAD^'),incomingHead);

  const upstream='phase-five-pull';
  git(plain,'push','-u','backup',replay+':refs/heads/'+upstream);
  git(remote,'switch','-q',upstream);
  git(remote,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Remote fast-forward','--allow-empty');
  const fastForward=git(remote,'rev-parse','HEAD');
  git(remote,'switch','-q','main');
  await setView('Status');
  const currentRow='section[aria-label="Local"] button[data-branch="'+replay+'"][aria-current="true"]';
  await until(()=>has(win,currentRow),'rebased branch is current');
  await click(win, '.git-detail button[aria-label="Hide Status"]');
  await evaluate(win,css=>document.querySelector(css).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:90,clientY:130})),currentRow);
  await click(win,'[role="menuitem"]','Pull');
  const pull='dialog[aria-label="Pull"]';
  await checkDialogWidth(win, 440);
  assert.equal(await contents(win,pull+' .git-action-preview'),'git pull --ff-only');
  await click(win,pull+' button','Execute');
  await checkExecution(win,'Pull',['Succeeded']);
  await until(()=>has(win,'.git-commit-row[aria-pressed="true"][data-sha="'+fastForward+'"]'),'fast-forward selects the updated HEAD in History');
  assert.equal(git(plain,'rev-parse','HEAD'),fastForward);
  await setView('Status');await click(win,sidebar+' button[aria-label="Pull"]');
  assert.equal(await contents(win,pull+' .git-action-preview'),'git pull --ff-only');
  await click(win,pull+' button','Execute');
  await checkExecution(win,'Pull',['Succeeded']);
  await until(async()=>!await has(win,pull),'up-to-date Pull completes');
  assert.ok(await has(win,'.git-detail[aria-label="Status"]'));
  assert.equal(git(plain,'rev-parse','HEAD'),fastForward);
}

app.once('browser-window-created', (_event, win) => {
  win.once('show', () => (process.argv.includes('--git-view-switch') ? checkViewSwitchWindows(win) :
    checkGitPage(win).then(() => checkStatus(win)).then(() => checkChunks(win)).then(() => checkBranchesAndPush(win))
    .then(()=>checkIntegrations(win))
    .then(()=>require('./check-git-stash.cjs')({win,plain,git,click,has,contents,evaluate,until,input,close,chooseProject,sidebar,dialog}))
    .then(()=>require('./check-git-history.cjs')({win,repository,remote,git,click,has,contents,evaluate,until,input,close,chooseProject}))).then(() => {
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
      chunks: [...document.querySelectorAll('.main .inline-review')].map(zone => zone.textContent),
      citations: [...document.querySelectorAll('.citation-composer .cite-chip')].map(chip=>chip.textContent),
      chunkPrompt: document.querySelector('[aria-label="Stage this chunk?"]')?.textContent,
    })).catch(() => 'Renderer unavailable.'));
    app.exit(1);
  }));
});
require('../dist-electron/main.cjs');
