import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import type { GitWorktree, GitWorktreeAction } from '../shared/gitWorktrees';
import { git } from './git';

type Run = (cwd: string, args: string[]) => Promise<string>;

const line = (value: string | Buffer) => value.toString().replace(/\r?\n$/, '');
function pathKey(path: string) {
  const normalized = resolve(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
const samePath = (left: string, right: string) => pathKey(left) === pathKey(right);

export async function worktreeCommonDir(root: string) {
  return realpath(line(await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])));
}

async function metadata(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

export async function repositoryWorktrees(root: string): Promise<GitWorktree[]> {
  const [inventory, currentRoot, common] = await Promise.all([
    git(root, ['worktree', 'list', '--porcelain', '-z']),
    git(root, ['rev-parse', '--show-toplevel'], [0, 128]),
    worktreeCommonDir(root),
  ]);
  const currentPath = line(currentRoot);
  return Promise.all(inventory.toString().split('\0\0').filter(Boolean).map(async (record, index) => {
    const attributes = new Map(record.split('\0').map(field => {
      const split = field.indexOf(' ');
      return split < 0 ? [field, ''] : [field.slice(0, split), field.slice(split + 1)];
    }));
    const rawPath = attributes.get('worktree');
    if (!rawPath || !isAbsolute(rawPath)) throw new Error('Invalid path in Git worktree list.');
    const path = normalize(rawPath);
    const head = attributes.get('HEAD');
    return {
      path, head: head && !/^0+$/.test(head) ? head : null,
      branch: attributes.get('branch')?.replace(/^refs\/heads\//, '') ?? null,
      main: index === 0, current: currentPath ? samePath(currentPath, path) : attributes.has('bare'), bare: attributes.has('bare'),
      accessible: index === 0
        ? await stat(path).then(info => info.isDirectory(), () => false)
        : await verifyWorktreeLink(common, path, path).then(() => true, () => false),
      locked: attributes.has('locked'), lockReason: attributes.get('locked') ?? '',
      prunable: attributes.has('prunable'), pruneReason: attributes.get('prunable') ?? '',
    };
  }));
}

function selectTree(trees: GitWorktree[], path: string) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Select a registered worktree.');
  const selected = trees.find(tree => samePath(tree.path, path));
  if (!selected) throw new Error('The worktree registration changed. Refresh the list.');
  if (selected.main) throw new Error('This action is unavailable for the main worktree.');
  return selected;
}

// Verify both halves of the link. An unrelated folder may now occupy the old
// path. A moved tree's relative .git pointer still describes its old location.
async function verifyWorktreeLink(common: string, oldPath: string, destination: string) {
  if (!(await stat(destination)).isDirectory()) throw new Error('Select the moved worktree directory.');
  const gitFile = join(destination, '.git');
  if (!(await metadata(gitFile))?.isFile()) throw new Error('The selected directory is not a linked worktree.');
  const pointer = line(await readFile(gitFile, 'utf8'));
  if (!pointer.startsWith('gitdir: ')) throw new Error('Invalid worktree .git file.');
  const admin = await realpath(resolve(oldPath, pointer.slice(8)));
  if (!samePath(dirname(admin), join(common, 'worktrees')))
    throw new Error('The selected directory belongs to another repository.');
  const registeredGitFile = resolve(admin, line(await readFile(join(admin, 'gitdir'), 'utf8')));
  if (!samePath(registeredGitFile, join(oldPath, '.git')))
    throw new Error('The directory does not match the selected worktree registration.');
}

async function checkDestination(root: string, kind: 'move' | 'repair', tree: GitWorktree, destination: string) {
  if (typeof destination !== 'string' || !isAbsolute(destination) || destination.includes('\0')
    || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(destination)))
    throw new Error('Enter the full destination path.');
  if (samePath(tree.path, destination)) throw new Error('Choose a different directory.');
  if (kind === 'repair') {
    if (tree.accessible || tree.locked) throw new Error('Select a missing, unlocked worktree.');
    await verifyWorktreeLink(await worktreeCommonDir(root), tree.path, destination);
    return;
  }
  if (tree.locked || !tree.accessible) throw new Error('Select an accessible, unlocked worktree.');
  if (await metadata(destination)) throw new Error('The destination already exists.');
  // Resolve the existing parent as well: a junction can lead back into the source.
  const parent = await realpath(dirname(destination));
  if (!(await stat(parent)).isDirectory()) throw new Error('The destination parent must be a directory.');
  const within = relative(await realpath(tree.path), parent);
  if (within === '' || (!isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep)))
    throw new Error('The destination is inside the worktree.');
}

export async function validateWorktreePath(root: string, kind: 'move' | 'repair', source: string, destination: string) {
  try {
    const selected = selectTree(await repositoryWorktrees(root), source);
    await checkDestination(root, kind, selected, destination);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function previewPrune(root: string, run: Run) {
  const report = (await run(root, ['worktree', 'prune', '--dry-run', '--verbose'])).trimEnd();
  if (!report) return '';
  // Git's report identifies administrative entries (worktrees/<id>). Also show
  // the registered paths, which can differ from those IDs after a worktree move.
  const paths = (await repositoryWorktrees(root)).filter(tree => tree.prunable).map(tree => tree.path);
  return [...paths, report].join('\n');
}

export async function applyWorktreeAction(root: string, action: GitWorktreeAction, run: Run, beforeRun?: () => Promise<void>) {
  if (action.type === 'prune') {
    if (!action.preview || await previewPrune(root, run) !== action.preview)
      throw new Error('The prune preview changed. Open Prune again to review the current entries.');
    await run(root, ['worktree', 'prune', '--verbose']);
    return;
  }
  const trees = await repositoryWorktrees(root);
  const tree = selectTree(trees, action.path);
  // Use another directory when the command itself will move or delete the current one.
  const cwd = tree.current && (action.type === 'move' || action.type === 'remove')
    ? trees.find(other => !other.current && other.accessible)?.path
    : root;
  if (!cwd) throw new Error('No other accessible directory in this repository.');
  let args: string[];
  switch (action.type) {
    case 'move': case 'repair':
      await checkDestination(root, action.type, tree, action.destination);
      args = action.type === 'move' ? ['move', tree.path, normalize(action.destination)] : ['repair', normalize(action.destination)];
      break;
    case 'remove':
      if (!tree.accessible || tree.locked) throw new Error('Select an accessible, unlocked worktree.');
      if (typeof action.force !== 'boolean') throw new Error('Invalid Force option.');
      args = ['remove', ...(action.force ? ['--force'] : []), tree.path];
      break;
    case 'lock':
      if (!tree.accessible || tree.locked || tree.prunable) throw new Error('Select an accessible, unlocked worktree.');
      if (typeof action.reason !== 'string' || action.reason.includes('\0')) throw new Error('Invalid lock reason.');
      args = ['lock', ...(action.reason.trim() ? ['--reason', action.reason] : []), tree.path];
      break;
    case 'unlock':
      if (!tree.locked) throw new Error('This worktree is no longer locked.');
      args = ['unlock', tree.path];
      break;
    default: throw new Error('Unknown worktree action.');
  }
  if ((action.type === 'move' || action.type === 'remove') && beforeRun) {
    await beforeRun();
    // Closing projects may wait on running sessions. Check the files and
    // destination again so a concurrently replaced directory isn't removed or nested into.
    await verifyWorktreeLink(await worktreeCommonDir(cwd), tree.path, tree.path);
    if (action.type === 'move') await checkDestination(cwd, 'move', tree, action.destination);
  }
  await run(cwd, ['worktree', ...args]);
  if (action.type === 'repair') {
    const destination = await realpath(action.destination);
    const updated = await repositoryWorktrees(root);
    if (!updated.some(item => samePath(item.path, destination) && item.accessible && !item.prunable)
      || updated.some(item => samePath(item.path, tree.path)))
      throw new Error('Git did not restore the selected worktree registration.');
  }
}
