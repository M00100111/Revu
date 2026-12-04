import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WorktreeProjects } from '../electron/worktreeProjects';
import { git } from '../server/git';
import { GitPageService } from '../server/gitPage';
import { Workspace } from '../server/workspace';

interface Fixture {
  root: string;
  linked: string;
  moved: string;
  workspace: Workspace;
  manager: WorktreeProjects;
  afterClose?: () => Promise<void>;
  persisted: string[][];
}

async function fixture(work: (context: Fixture) => Promise<void>) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'revu-worktree-projects-')));
  const root = join(directory, 'main');
  const linked = join(directory, 'topic');
  const workspace = new Workspace();
  try {
    await mkdir(root);
    await git(root, ['init', '-q', '-b', 'main']);
    await git(root, ['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',
      'commit', '-qm', 'Initial', '--allow-empty']);
    await git(root, ['worktree', 'add', '-q', '-b', 'topic', linked]);
    await mkdir(join(linked, 'client'));
    const service = new GitPageService(join(directory, 'history.json'));
    const context: Fixture = {
      root, linked, moved: join(directory, 'moved'), workspace, persisted: [],
      manager: new WorktreeProjects(root, linked, service, workspace, async id => {
        workspace.remove(id);
        await context.afterClose?.();
      }, async () => {
        context.persisted.push([...workspace.projects.values()].map(project => project.root));
      }),
    };
    await work(context);
  } finally {
    workspace.dispose();
    await rm(directory, {recursive: true, force: true});
  }
}

test('moving the active worktree restores each open project at its new relative path and keeps other project IDs', () =>
  fixture(async ({root, linked, moved, workspace, manager, persisted}) => {
    const main = await workspace.add(root);
    const tree = await workspace.add(linked);
    const child = await workspace.add(join(linked, 'client'));
    const result = await manager.execute({type: 'move', path: linked, destination: moved});
    assert.equal(result.error, undefined);
    assert.deepEqual(result.closed.sort(), [tree.id, child.id].sort());
    const restored = new Map(result.restored.map(item => [item.previousId, item.project.root]));
    assert.equal(restored.get(tree.id), moved);
    assert.equal(restored.get(child.id), join(moved, 'client'));
    assert.equal(workspace.get(main.id).root, root);
    assert.deepEqual(persisted, [[root, moved, join(moved, 'client')]]);
    assert.equal((await manager.list()).find(entry => entry.current)?.path, moved);
    const reopened = await manager.open(moved);
    assert.equal(reopened.id, result.restored.find(item => item.previousId === tree.id)?.project.id);
  }));

test('moving with only a subproject open restores only that subproject', () =>
  fixture(async ({linked, moved, workspace, manager}) => {
    const child = await workspace.add(join(linked, 'client'));
    const result = await manager.execute({type: 'move', path: linked, destination: moved});
    assert.equal(result.error, undefined);
    assert.deepEqual(result.closed, [child.id]);
    assert.deepEqual([...workspace.projects.values()].map(project => project.root), [join(moved, 'client')]);
  }));

test('move failure after project closure reopens the project in its original location', () =>
  fixture(async context => {
    const {linked, moved, workspace, manager} = context;
    const child = await workspace.add(join(linked, 'client'));
    context.afterClose = () => mkdir(moved);
    const result = await manager.execute({type: 'move', path: linked, destination: moved});
    assert.ok(result.error);
    assert.deepEqual(result.closed, [child.id]);
    assert.equal(result.restored[0].project.root, join(linked, 'client'));
    assert.equal(result.restored[0].previousId, child.id);
    assert.equal((await manager.list()).find(entry => entry.current)?.path, linked);
  }));

test('dirty removal closes affected File projects even if Git refuses removal', () =>
  fixture(async ({root, linked, workspace, manager, persisted}) => {
    const main = await workspace.add(root);
    const target = await workspace.add(linked);
    await writeFile(join(linked, 'draft.txt'), 'untracked');
    const result = await manager.execute({type: 'remove', path: linked, force: false});
    assert.ok(result.error);
    assert.deepEqual(result.closed, [target.id]);
    assert.deepEqual(result.restored, []);
    assert.deepEqual(persisted, [[root]]);
    assert.equal(workspace.get(main.id).root, root);
    assert.equal((await manager.list()).find(entry => entry.current)?.path, linked);
  }));
