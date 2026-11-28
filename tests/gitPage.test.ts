import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from '../server/git';
import { GitPageService, gitWorktree } from '../server/gitPage';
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

test('manual and automatic Fetch coalesce, preserve errors and retain the last manual output after history pruning', () => fixture(async (service, folder, file, events) => {
  await service.initialize(folder);
  const [automatic, manual] = await Promise.all([service.fetch(folder, 'auto'), service.fetch(folder, 'manual')]);
  assert.equal(automatic.id, manual.id);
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
  assert.deepEqual(await restored.commands.list(folder), [failed]);
  assert.deepEqual(await restored.commands.latestManual(folder), manual);
  assert.deepEqual(await restored.commands.list(join(folder, 'another')), []);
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
