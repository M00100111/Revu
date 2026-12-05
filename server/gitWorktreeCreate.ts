import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { worktreeCreateCommand, type GitWorktreeCreateRequest } from '../shared/gitWorktreeCreate';
import { git } from './git';
import { repositoryBranches, validateNewName } from './gitBranches';
import { gitCommitObject } from './gitCommitObject';
import { repositoryWorktrees, worktreeCommonDir } from './gitWorktrees';

// Git can create missing parent directories. Resolve the existing prefix so a junction
// or symlink in the parent path cannot disguise a registered worktree or Git directory.
async function canonicalDestination(path: string): Promise<string> {
  let existing = path;
  const missing: string[] = [];
  for (;;) {
    try {
      const prefix = await realpath(existing);
      if (missing.length && !(await stat(prefix)).isDirectory()) throw new Error('The destination parent must be a directory.');
      return join(prefix, ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(existing) === existing) throw error;
      missing.push(basename(existing));
      existing = dirname(existing);
    }
  }
}

export async function prepareWorktreeCreate(root: string, request: GitWorktreeCreateRequest) {
  if (!request) throw new Error('Select a worktree mode.');
  const {branch, commit, destination, mode, newBranch, remote, track} = request;
  const isRemote = remote !== undefined;
  const isCommit = commit !== undefined;
  if (isCommit && (branch !== undefined || isRemote)) throw new Error('Select a single worktree source.');
  if (mode !== 'checkout' && mode !== (isRemote || isCommit ? 'detach' : 'switch')) throw new Error('Invalid worktree mode for this source.');
  if (isRemote && mode === 'checkout' ? typeof track !== 'boolean' : track !== undefined) throw new Error('Invalid Track setting.');
  const [branches, trees] = await Promise.all([repositoryBranches(root), repositoryWorktrees(root)]);
  const candidates = isRemote ? branches.remotes.find(group => group.name === remote)?.branches : branches.local;
  const source = isCommit ? await gitCommitObject(root, commit) : candidates?.find(item => item.name === branch);
  if (!source) throw new Error(`The selected ${isRemote ? 'remote' : 'local'} branch is no longer available.`);
  if (mode === 'switch' && branch?.startsWith('-')) throw new Error('This name cannot be checked out as a local branch.');
  const selectedName = mode === 'switch' ? branch : newBranch;
  const registered = mode !== 'detach' && trees.find(tree => tree.branch === selectedName);
  if (mode === 'checkout') {
    await validateNewName(root, branches, newBranch);
    // Let Git decide whether a case variant resolves on this ref storage/filesystem.
    if (branches.local.some(item => item.name.toLowerCase() === newBranch.toLowerCase()) &&
      (await git(root, ['show-ref', '--verify', '--hash', 'refs/heads/' + newBranch], [0, 128])).length)
      throw new Error('A local branch with this name already exists.');
    if (branches.local.some(item => item.name.startsWith(newBranch + '/') || newBranch.startsWith(item.name + '/')))
      throw new Error('The new name conflicts with an existing branch path.');
  }
  if (registered) {
    const reason = registered.prunable ? 'Branch has a prunable worktree at ' : 'Branch already checked out at ';
    throw new Error(reason + registered.path);
  }
  if (typeof destination !== 'string' || !isAbsolute(destination) || destination.includes('\0')
    || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(destination)))
    throw new Error('Enter the full destination path.');
  const path = resolve(destination);
  if (process.platform === 'win32') {
    const invalidName = /[<>:"|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/i;
    if (path.startsWith('\\\\.\\') || path.slice(parse(path).root.length).split(sep).some(part => invalidName.test(part)))
      throw new Error('Enter a valid Windows directory path.');
  }
  const [canonical, common] = await Promise.all([canonicalDestination(path), worktreeCommonDir(root)]);
  const fromGit = relative(common, canonical);
  if (canonical.split(sep).some(part => part.toLowerCase() === '.git') ||
    (!isAbsolute(fromGit) && fromGit !== '..' && !fromGit.startsWith('..' + sep)))
    throw new Error('Choose a directory outside Git metadata.');
  if (trees.some(tree => relative(tree.path, canonical) === ''))
    throw new Error('This path is already registered as a worktree.');
  try {
    const entry = await lstat(path);
    if (!entry.isDirectory() || (await readdir(path)).length)
      throw new Error('The destination must be a new or empty directory.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return {args: worktreeCreateCommand({...request, destination:path}, source), path: canonical};
}
