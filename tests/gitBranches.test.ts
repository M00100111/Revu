import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from '../server/git';
import { applyBranchAction, repositoryBranches } from '../server/gitBranches';
import type { GitBranchAction } from '../shared/gitBranches';

async function fixture(run: (root: string, bare: string) => Promise<void>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'revu-branches-')));
  try {
    const root = join(directory, 'working tree'), bare = join(directory, 'remote.git');
    await mkdir(root);
    await git(root, ['init', '-b', 'main']);
    await git(root, ['init', '--bare', bare]);
    await git(root, ['config', 'user.name', 'Revu Test']);
    await git(root, ['config', 'user.email', 'test@example.invalid']);
    await run(root, bare);
  } finally { await rm(directory, {recursive: true, force: true}); }
}

const commit = (root: string, message: string) =>
  git(root, ['-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', message]);
const tip = async (root: string, ref: string) => (await git(root, ['rev-parse', '--verify', ref])).toString().trim();
function action(root: string, input: GitBranchAction, history: string[][] = []) {
  return applyBranchAction(root, input, async args => { history.push(args); await git(root, args); });
}

test('branch inventory handles unborn/detached HEAD, sorting, empty remotes, custom fetch mappings and diverged or missing upstreams', () => fixture(async (root, bare) => {
  await git(root, ['remote', 'add', 'empty', bare]);
  const initial = await repositoryBranches(root);
  assert.deepEqual(initial, {current: 'main', detachedSha: null, local: [], remotes: [{name: 'empty', branches: []}]});
  await commit(root, 'base');
  const base = await tip(root, 'HEAD');
  await git(root, ['branch', 'master']);
  await git(root, ['remote', 'add', 'backup/team', bare]);
  await git(root, ['config', 'remote.backup/team.fetch', '+refs/heads/*:refs/snapshots/revu/*']);
  await git(root, ['push', 'backup/team', 'refs/heads/main:refs/heads/feature/nested']);
  await git(root, ['fetch', 'backup/team']);
  const tracked = 'refs/snapshots/revu/feature/nested';
  const set: string[][] = [];
  await action(root, {type: 'upstream', name: 'main', remote: 'backup/team', branch: 'feature/nested'}, set);
  assert.deepEqual(set, [['branch', '--set-upstream-to=' + tracked, 'main']]);
  await git(root, ['switch', '-c', 'another']);
  await commit(root, 'upstream only');
  const remoteTip = await tip(root, 'HEAD');
  await git(root, ['push', 'backup/team', 'another:refs/heads/feature/nested']);
  await action(root, {type: 'switch', name: 'main'});
  await commit(root, 'local only');
  await git(root, ['branch', '--set-upstream-to=main', 'master']);
  const snapshot = await repositoryBranches(root);
  assert.deepEqual(snapshot.local.map(row => row.name), ['main', 'master', 'another']);
  assert.deepEqual(snapshot.remotes[0].branches, [{name: 'feature/nested', sha: remoteTip, startPoint: tracked, trackingRef: tracked}]);
  assert.deepEqual(snapshot.local[0].upstream, {remote: 'backup/team', branch: 'feature/nested', trackingRef: tracked, sha: remoteTip});
  assert.deepEqual([snapshot.local[0].ahead, snapshot.local[0].behind], [1, 1]);
  assert.deepEqual([snapshot.local[1].ahead, snapshot.local[1].behind, snapshot.local[1].upstream?.remote], [0, 1, '.']);
  assert.deepEqual([snapshot.local[2].ahead, snapshot.local[2].behind], [null, null]);
  await git(root, ['update-ref', '-d', tracked]);
  const gone = (await repositoryBranches(root)).local[0];
  assert.deepEqual([gone.upstream?.branch, gone.upstream?.sha, gone.ahead, gone.behind], ['feature/nested', null, null, null]);
  await git(root, ['switch', '--detach', base]);
  const detached = await repositoryBranches(root);
  assert.equal(detached.current, null);
  assert.ok(detached.detachedSha && base.startsWith(detached.detachedSha));
}));

test('pin, renamed pins, validated checkout and safe/force delete use the selected local branch', () => fixture(async (root) => {
  await commit(root, 'base');
  const base = await tip(root, 'HEAD');
  await git(root, ['branch', 'feature/nested']);
  await commit(root, 'later');
  const later = await tip(root, 'HEAD');
  await git(root, ['tag', 'feature/nested', later]);
  const history: string[][] = [];
  await action(root, {type: 'pin', name: 'feature/nested', pinned: true}, history);
  assert.equal((await repositoryBranches(root)).local.find(row => row.name === 'feature/nested')?.pinned, true);
  await action(root, {type: 'checkout', name: 'derived', from: 'feature/nested'}, history);
  assert.equal(await tip(root, 'HEAD'), base);
  assert.deepEqual(history, [['checkout', '-b', 'derived', 'refs/heads/feature/nested']]);
  await assert.rejects(action(root, {type: 'checkout', name: 'main', from: 'derived'}), /already exists/);
  await assert.rejects(action(root, {type: 'checkout', name: '-B', from: 'derived'}), /branch name/);
  await assert.rejects(action(root, {type: 'rename', name: 'derived', newName: '@{-1}'}), /branch name/);
  await action(root, {type: 'rename', name: 'feature/nested', newName: 'Feature.renamed'});
  assert.equal((await repositoryBranches(root)).local.find(row => row.name === 'Feature.renamed')?.pinned, true);
  await action(root, {type: 'pin', name: 'Feature.renamed', pinned: false});
  assert.equal((await repositoryBranches(root)).local.find(row => row.name === 'Feature.renamed')?.pinned, false);
  await action(root, {type: 'switch', name: 'Feature.renamed'});
  await commit(root, 'feature only');
  await action(root, {type: 'pin', name: 'Feature.renamed', pinned: true});
  await action(root, {type: 'switch', name: 'main'});
  await assert.rejects(action(root, {type: 'delete', name: 'Feature.renamed', force: false}), /merged/i);
  await action(root, {type: 'delete', name: 'Feature.renamed', force: true});
  await git(root, ['branch', 'Feature.renamed']);
  assert.equal((await repositoryBranches(root)).local.find(row => row.name === 'Feature.renamed')?.pinned, false);
}));

test('remote checkout excludes HEAD aliases and remote deletion never deletes a same-named tag', () => fixture(async (root, bare) => {
  await commit(root, 'initial');
  const base = await tip(root, 'HEAD');
  const name = 'feature/nested';
  await git(root, ['remote', 'add', 'origin', bare]);
  await git(root, ['push', 'origin', 'main:refs/heads/' + name]);
  await git(root, ['fetch', 'origin']);
  await git(root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/' + name]);
  await commit(root, 'unrelated tag');
  await git(root, ['tag', 'origin/' + name]);
  await git(root, ['tag', name]);
  await git(root, ['push', 'origin', 'refs/tags/' + name]);
  const branches = await repositoryBranches(root);
  assert.deepEqual(branches.remotes[0].branches.map(row => row.name), [name]);
  await action(root, {type: 'checkout', remote: 'origin', from: name, name: 'local'});
  assert.equal(await tip(root, 'HEAD'), base);
  await action(root, {type: 'deleteRemote', remote: 'origin', name});
  assert.equal((await git(root, ['ls-remote', '--heads', 'origin'])).length, 0);
  assert.match((await git(root, ['ls-remote', '--tags', 'origin'])).toString(), /refs\/tags\/feature\/nested/);
  await git(root, ['update-ref', 'refs/remotes/origin/' + name, base]);
  const retry: string[][] = [];
  await action(root, {type: 'deleteRemote', remote: 'origin', name}, retry).catch(error => assert.match(String(error), /does not exist/i));
  assert.deepEqual(retry, [['push', 'origin', '--delete', 'refs/heads/' + name]]);
  assert.match((await git(root, ['ls-remote', '--tags', 'origin'])).toString(), /refs\/tags\/feature\/nested/);
}));
