import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from '../server/git';
import { GitPageService, gitWorktree } from '../server/gitPage';
import { basicCommits, repositoryStatus, stagedPreview } from '../server/gitStatus';
import { statusCommandPreview } from '../shared/gitStatus';
import { Workspace } from '../server/workspace';
import type { GitCommandRecord } from '../shared/gitPage';

async function fixture(run: (service: GitPageService, folder: string, file: string, events: GitCommandRecord[]) => Promise<void>) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'revu-git-page-')));
  const folder = join(temp, 'work tree');
  const file = join(temp, 'history', 'git.json');
  const events: GitCommandRecord[] = [];
  try {
    await mkdir(folder);
    await run(new GitPageService(file, record => events.push({ ...record })), folder, file, events);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

test('initialize only a non-repository, bind the open project and reuse the worktree from a subfolder', () => fixture(async (service, folder) => {
  assert.equal(await gitWorktree(folder), null);
  const workspace = new Workspace();
  try {
    const project = workspace.get((await workspace.add(folder)).id);
    await workspace.syncRepository(project, await service.initialize(folder));
    assert.equal(project.git, true);
    assert.equal(project.repo, folder);
    assert.ok(project.gitWatcher);
    const child = join(folder, 'sub');
    await mkdir(child);
    assert.equal(await service.initialize(child), folder);
    assert.deepEqual((await service.commands.list(folder)).map(record => record.command), ['git init .']);
  } finally { workspace.dispose(); }
}));

test('file-level staging, unborn reset, staged preview, multiline commit and repository history', () => fixture(async (service, root) => {
  await service.initialize(root);
  for (const [key, value] of [['user.name','Fixture'],['user.email','fixture@example.test'],['commit.gpgSign','false'],['core.autocrlf','false']])
    await git(root, ['config', '--local', key, value]);
  const path = 'sample [ab].txt';
  await writeFile(join(root, path), 'first\n');
  await writeFile(join(root, 'sample a.txt'), 'other\n');
  let state = await repositoryStatus(root);
  assert.deepEqual(state.author, {name:'Fixture',email:'fixture@example.test'});
  assert.deepEqual(await basicCommits(root), []);
  assert.equal(state.head, null);
  const file = state.working.find(row => row.path === path)!;
  assert.equal(file.untracked, true);
  await service.statusAction(root, {type:'stage',file});
  await writeFile(join(root, path), 'second\n');
  state = await repositoryStatus(root);
  assert.deepEqual(state.staged, [{path,kind:'A',untracked:false}]);
  assert.deepEqual(state.working.find(row => row.path === path), {path,kind:'M',untracked:false});
  const preview = await stagedPreview(root,path);
  assert.equal(preview.text, 'first\n');
  assert.match(preview.patch, /\+first/);
  await service.statusAction(root, {type:'unstage',file:state.staged[0]});
  assert.equal((await repositoryStatus(root)).staged.length, 0);
  assert.equal(await readFile(join(root, path),'utf8'), 'second\n');
  await service.statusAction(root, {type:'stageAll'});
  await service.statusAction(root, {type:'unstageAll'});
  assert.equal((await repositoryStatus(root)).staged.length, 0);
  await service.statusAction(root, {type:'stage',file});
  await writeFile(join(root,path),'third\n');
  const action = {type:'commit',message:'Initial\n\nSome details'} as const;
  assert.equal(statusCommandPreview(action,state), 'git commit -m "Initial\n\nSome details"');
  const {head} = await service.statusAction(root, action);
  const commits = await basicCommits(root);
  assert.equal(commits[0].sha, head);
  assert.equal(commits[0].subject, 'Initial');
  assert.equal(commits[0].author, 'Fixture');
  assert.deepEqual(await basicCommits(root,1), []);
  assert.match((await git(root,['log','-1','--format=%B'])).toString(), /Initial\n\nSome details/);
  state = await repositoryStatus(root);
  const modified = state.working.find(row => row.path === path)!;
  await assert.rejects(service.statusAction(root, {type:'remove',file:modified}), /changes|modification/i);
  await service.statusAction(root, {type:'discard',file:modified});
  assert.equal(await readFile(join(root,path),'utf8'), 'second\n');
  await rm(join(root,path));
  const deleted = (await repositoryStatus(root)).working.find(row => row.path === path)!;
  await service.statusAction(root, {type:'remove',file:deleted});
  assert.equal((await repositoryStatus(root)).staged[0].kind, 'D');
  assert.equal((await stagedPreview(root,path)).text, 'second\n');
}));

test('Clear honors unborn selections, groups real steps, and stops before cleaning on failure', () => fixture(async (service, root) => {
  await service.initialize(root);
  const plain = join(root, 'draft.txt');
  const clear = {type:'clear',unstaged:true,staged:false,untracked:true} as const;
  await writeFile(plain,'draft');
  assert.equal(statusCommandPreview(clear,await repositoryStatus(root)), 'git clean -fd');
  await assert.rejects(service.statusAction(root,{...clear,staged:true}), /initial commit/);
  await service.statusAction(root,clear);
  await assert.rejects(readFile(plain),{code:'ENOENT'});
  await writeFile(plain,'index');
  await service.statusAction(root,{type:'stageAll'});
  await writeFile(plain,'worktree');
  await service.statusAction(root,{...clear,untracked:false});
  assert.equal(await readFile(plain,'utf8'),'index');
  await git(root, ['-c','user.name=Fixture','-c','user.email=a@example.test','-c','commit.gpgSign=false','commit','-m','Initial']);
  await writeFile(join(root,'scratch'),'keep');
  await writeFile(join(root,'.git','index.lock'),'');
  const all = {...clear,staged:true};
  await assert.rejects(service.statusAction(root,all),/index.lock/);
  assert.equal(await readFile(join(root,'scratch'),'utf8'),'keep');
  let record = (await service.commands.list(root))[0];
  assert.equal(record.command,'git reset --hard HEAD && git clean -fd');
  assert.deepEqual(record.steps?.map(step=>step.status),['Failed','Not run']);
  await rm(join(root,'.git','index.lock'));
  await service.statusAction(root,all);
  record = (await service.commands.list(root))[0];
  assert.deepEqual(record.steps?.map(step=>step.status),['Succeeded','Succeeded']);
  assert.equal(record.status,'Succeeded');
  await assert.rejects(readFile(join(root,'scratch')),{code:'ENOENT'});
}));

test('Ignore uses a rooted literal rule and Remove rechecks whether the selected path is still untracked', () => fixture(async (service,root) => {
  await service.initialize(root);
  await writeFile(join(root,'.gitignore'),'existing');
  await mkdir(join(root,'space dir'));
  const path='space dir/log[1].txt';
  const other='space dir/log1.txt';
  await writeFile(join(root,path),'ignored');
  await writeFile(join(root,other),'kept');
  const {working} = await repositoryStatus(root);
  const row = working.find(row=>row.path===path)!;
  await service.statusAction(root,{type:'ignore',file:row});
  assert.equal(await readFile(join(root,path),'utf8'),'ignored');
  assert.equal((await repositoryStatus(root)).working.some(file=>file.path===path),false);
  assert.ok((await repositoryStatus(root)).working.some(file=>file.path===other));
  assert.match(await readFile(join(root,'.gitignore'),'utf8'),/^existing\n\//);
  const untracked = working.find(row=>row.path===other)!;
  await git(root,['add','--',other]);
  await assert.rejects(service.statusAction(root,{type:'remove',file:untracked}),/status changed/);
  await git(root,['reset','--',other]);
  await service.statusAction(root,{type:'remove',file:untracked});
  await assert.rejects(readFile(join(root,other)),{code:'ENOENT'});
}));

test('the navigation project is shared between concurrent opens and staged binary content is reported', () => fixture(async (service,root) => {
  await service.initialize(root);
  const workspace = new Workspace();
  try {
    const [first, second] = await Promise.all([workspace.add(root), workspace.add(root)]);
    assert.equal(first.id, second.id);
    assert.equal(workspace.projects.size, 1);
    await writeFile(join(root,'data.bin'),Buffer.from([0,193,224]));
    await service.statusAction(root,{type:'stageAll'});
    const preview = await stagedPreview(root,'data.bin');
    assert.match(preview.reason ?? '',/Binary file/);
    assert.equal(preview.text,'');
    await assert.rejects(stagedPreview(root,'../data.bin'),/Invalid repository file path/);
  } finally { workspace.dispose(); }
}));

test('reject damaged metadata and bare repositories instead of offering to initialize them', () => fixture(async (service, folder) => {
  await mkdir(join(folder, '.git'));
  await assert.rejects(service.initialize(folder), /metadata/);
  const bare = join(folder, 'bare');
  await git(folder, ['init', '--bare', bare]);
  await assert.rejects(service.initialize(bare), /work tree/i);
  assert.deepEqual(await service.commands.list(folder), []);
}));

test('repository settings apply additions, changes and removal and detect stale edits', () => fixture(async (service, folder) => {
  await service.initialize(folder);
  const initial = await service.config(folder);
  const wanted = { userName: 'Two Words', email: 'test@example.test', remotes: [{ name: 'backup', url: folder }] };
  assert.deepEqual(await service.saveConfig(folder, initial, wanted), wanted);
  assert.deepEqual(await service.saveConfig(folder, initial, wanted), wanted);
  await git(folder, ['config', '--local', 'user.name', 'External']);
  await assert.rejects(service.saveConfig(folder, wanted, { ...wanted, userName: 'Edited' }), /settings changed/);
  const second = await service.saveConfig(folder, wanted, { ...wanted, email: '', remotes: [{ name: 'backup', url: '../another' }] });
  assert.deepEqual(second, { userName: 'External', email: '', remotes: [{ name: 'backup', url: '../another' }] });
  const third = await service.saveConfig(folder, second, { ...second, remotes: [{ name: '', url: 'ignored' }] });
  assert.deepEqual(third.remotes, []);
}));

test('manual and automatic Fetch coalesce, preserve errors and have independent history limits', () => fixture(async (service, folder, file, events) => {
  await service.initialize(folder);
  const [automatic, manual, joined] = await Promise.all([
    service.fetch(folder, 'auto'), service.fetch(folder, 'manual', 'first'), service.fetch(folder, 'manual', 'second'),
  ]);
  assert.equal(automatic.id, manual.id);
  assert.equal(joined.id, manual.id);
  assert.equal(manual.executionId, 'first');
  assert.deepEqual(manual.joinedExecutionIds, ['second']);
  assert.ok(events.some(record => record.status === 'Running' && record.source === 'manual' && record.joinedExecutionIds?.includes('second')));
  assert.equal(manual.source, 'manual');
  assert.equal(manual.status, 'Succeeded');
  assert.ok(events.some(record => record.id === manual.id && record.status === 'Running'));
  assert.equal(events.at(-1)?.status, 'Succeeded');
  await git(folder, ['remote', 'add', 'missing', join(folder, 'no-such-repo')]);
  const failed = await service.fetch(folder, 'auto');
  assert.equal(failed.status, 'Failed');
  assert.ok(failed.output.trim().length > 0);
  await service.commands.setLimit(1);
  const restored = new GitPageService(file);
  assert.deepEqual(await restored.commands.list(folder), [failed, manual]);
  assert.deepEqual(await restored.commands.latestManual(folder), manual);
  assert.deepEqual(await restored.commands.list(join(folder, 'another')), []);
}));

test('history recovers the manual entry saved separately by earlier versions', () => fixture(async (service, folder, file) => {
  await service.initialize(folder);
  const manual = await service.commands.latestManual(folder);
  const automatic = await service.fetch(folder, 'auto');
  await writeFile(file, JSON.stringify([[folder, {records: [automatic], lastManual: manual}]]));
  const restored = new GitPageService(file);
  await restored.commands.setLimit(1);
  assert.deepEqual(await restored.commands.list(folder), [automatic, manual]);
}));

test('promoting an evicted automatic command retains it once under the manual allowance', () => fixture(async (service, root) => {
  const commands = service.commands;
  await commands.setLimit(1);
  await commands.start(root, 'first manual', 'manual');
  const promoted = await commands.start(root, 'promoted fetch', 'auto');
  const remaining = await commands.start(root, 'second fetch', 'auto');
  commands.manual(promoted);
  commands.manual(promoted);
  const records = await commands.list(root);
  assert.deepEqual(records.filter(record => record.source === 'auto'), [remaining]);
  assert.deepEqual(records.filter(record => record.source === 'manual'), [promoted]);
  assert.deepEqual(await commands.latestManual(root), promoted);
}));

test('a rejected preview command publishes and persists one failed result', () => fixture(async (service, root, file, events) => {
  const tracking = {executionId: 'push', executionItem: 'topic'};
  const record = await service.commands.rejected(root, 'git push origin topic', 'Cannot fetch https://user:key@remote/path', tracking);
  assert.equal(record.status, 'Failed');
  assert.equal(record.source, 'manual');
  assert.equal(record.startedAt, record.finishedAt);
  assert.equal(record.executionId, tracking.executionId);
  assert.equal(record.executionItem, tracking.executionItem);
  assert.equal(record.output, 'Cannot fetch https://***@remote/path');
  assert.deepEqual(events, [record]);
  assert.deepEqual(await new GitPageService(file).commands.list(root), [record]);
}));

test('fetch updates the tracking refs of every configured remote while recording one user operation', () => fixture(async (service, folder) => {
  await service.initialize(folder);
  const upstream = join(folder, 'upstream');
  await mkdir(upstream);
  await git(upstream, ['init', '-b', 'main']);
  await git(upstream, ['-c', 'user.name=Test', '-c', 'user.email=test@example.test',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'first']);
  for (const name of ['origin', 'backup']) await git(folder, ['remote', 'add', name, upstream]);
  const record = await service.fetch(folder, 'manual');
  assert.equal(record.status, 'Succeeded');
  const commit = await git(upstream, ['rev-parse', 'HEAD']);
  for (const name of ['origin', 'backup']) assert.deepEqual(await git(folder, ['rev-parse', name + '/main']), commit);
  assert.deepEqual((await service.commands.list(folder)).map(item => item.command), ['git fetch --all', 'git init .']);
}));
