import { branchCommand, type GitBranches, type GitBranchAction, type GitLocalBranch, type GitRemoteBranch } from '../shared/gitBranches';
import { git } from './git';
import { repositoryWorktrees } from './gitWorktrees';

const heads = 'refs/heads/';
const tracking = 'refs/remotes/';
const format = ['refname', 'refname:short', 'objectname', 'symref', 'upstream', 'upstream:remotename', 'upstream:remoteref', 'upstream:track,nobracket']
  .map(field => '%(' + field + ')').join('%00');

function configPairs(buffer: Buffer) {
  return buffer.toString().split('\0').filter(Boolean).map(pair => {
    const split = pair.indexOf('\n');
    return split < 0 ? [pair, ''] : [pair.slice(0, split), pair.slice(split + 1)];
  });
}

interface FetchMapping {source: string; destination: string}
interface Remote {name: string; mappings: FetchMapping[]; exclusions: string[]; branches: Map<string, GitRemoteBranch>}

// A fetch refspec can map either one ref or a pattern with one '*'.
function capture(pattern: string, value: string) {
  const star = pattern.indexOf('*');
  if (star < 0) return pattern === value ? '' : null;
  const prefix = pattern.slice(0, star), suffix = pattern.slice(star + 1);
  return value.length >= prefix.length + suffix.length && value.startsWith(prefix) && value.endsWith(suffix)
    ? value.slice(prefix.length, value.length - suffix.length) : null;
}

function compareNames(a: {name: string}, b: {name: string}) {
  const rank = (name: string) => name === 'main' ? 0 : name === 'master' ? 1 : 2;
  return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name);
}

function startPoint(ref: string, short: string, expected: string) {
  // Git's shortest unambiguous ref differentiates branches from same-named tags.
  // A bare hex object name or a pseudo-ref can also resolve directly to an object.
  return short === expected && !/^(?:[0-9a-fA-F]{4,64}|[A-Z_]+|@)$/.test(expected)
    ? short : ref;
}

export async function repositoryBranches(root: string): Promise<GitBranches> {
  const [remoteNames, config, localPins, head] = await Promise.all([
    git(root, ['remote']),
    git(root, ['config', '-z', '--get-regexp', '^(remote\\..*\\.fetch|branch\\..*\\.(remote|merge))$'], [0, 1]),
    git(root, ['config', '--local', '-z', '--get-regexp', '^branch\\..*\\.revupinned$'], [0, 1]),
    git(root, ['symbolic-ref', '--quiet', 'HEAD'], [0, 1]),
  ]);
  const headRef = head.toString().trim();
  const current = headRef.startsWith(heads) ? headRef.slice(heads.length) : null;
  const detachedSha = current ? null : (await git(root, ['rev-parse', '--short', '--verify', 'HEAD'])).toString().trim();
  const remotes = new Map<string, Remote>();
  for (const name of remoteNames.toString().split(/\r?\n/).filter(Boolean))
    remotes.set(name, {name, mappings: [], exclusions: [], branches: new Map()});

  const namespaces = new Set(['refs/heads', 'refs/remotes']);
  const branchConfig = new Map<string, string>();
  for (const [key, value] of configPairs(config)) {
    if (key.startsWith('branch.')) {
      if (!key.endsWith('.merge') || !branchConfig.has(key)) branchConfig.set(key, value);
      continue;
    }
    const remote = remotes.get(key.slice('remote.'.length, -'.fetch'.length));
    if (!remote) continue;
    if (value.startsWith('^')) { remote.exclusions.push(value.slice(1)); continue; }
    const [source, destination] = value.replace(/^\+/, '').split(':');
    if (!source || !destination?.startsWith('refs/')) continue;
    remote.mappings.push({source, destination});
    if (!destination.startsWith(heads) && !destination.startsWith(tracking)) {
      const fixed = destination.split('*')[0];
      namespaces.add(destination.includes('*') ? fixed.slice(0, fixed.lastIndexOf('/')) : destination);
    }
  }
  const pins = new Set(configPairs(localPins).filter(([, value]) => /^(true|on|yes|1)$/i.test(value))
    .map(([key]) => key.slice('branch.'.length, -'.revupinned'.length)));
  const output = await git(root, ['-c', 'core.warnAmbiguousRefs=true', 'for-each-ref', '--format=' + format, ...namespaces], [0], {LC_ALL: 'C'});
  const rows = output.toString().split(/\r?\n/).filter(Boolean).map(row => row.split('\0'));
  const tips = new Map(rows.map(([ref, , sha]) => [ref, sha]));
  const local: GitLocalBranch[] = [];
  for (const [ref, short, sha, symbolic, upstreamRef, remoteName, remoteRef, counts] of rows) {
    if (ref.startsWith(heads)) {
      const name = ref.slice(heads.length);
      const remote = remoteName || branchConfig.get('branch.' + name + '.remote');
      const merge = remoteRef || branchConfig.get('branch.' + name + '.merge');
      const tip = tips.get(upstreamRef) ?? null;
      const upstream = remote && merge?.startsWith(heads)
        ? {remote, branch: merge.slice(heads.length), trackingRef: upstreamRef || null, sha: tip} : null;
      local.push({name, sha, startPoint: startPoint(ref, short, name), pinned: pins.has(name), upstream,
        ahead: tip ? Number(/ahead (\d+)/.exec(counts)?.[1] ?? 0) : null,
        behind: tip ? Number(/behind (\d+)/.exec(counts)?.[1] ?? 0) : null});
    }
    if (symbolic) continue;
    for (const remote of remotes.values()) {
      for (const {source, destination} of remote.mappings) {
        const part = capture(destination, ref);
        if (part === null) continue;
        const original = source.replace('*', () => part);
        if (!original.startsWith(heads) || remote.exclusions.some(pattern => capture(pattern, original) !== null)) continue;
        const name = original.slice(heads.length);
        if (!remote.branches.has(name)) {
          remote.branches.set(name, {name, sha, trackingRef: ref, startPoint: startPoint(ref, short, remote.name + '/' + name)});
        }
      }
    }
  }
  return {current, detachedSha, local: local.sort(compareNames),
    remotes: Array.from(remotes.values(), ({name, branches}) => ({name, branches: [...branches.values()].sort(compareNames)}))};
}

export async function branchesWithWorktrees(root: string): Promise<GitBranches> {
  const [branches, trees] = await Promise.all([repositoryBranches(root), repositoryWorktrees(root)]);
  const occupied = new Map(trees.filter(tree => !tree.current && !tree.bare && tree.branch).map(tree => [tree.branch, tree]));
  for (const branch of branches.local) {
    const tree = occupied.get(branch.name);
    if (tree && branch.name !== branches.current)
      branch.worktree = {path:tree.path, accessible:tree.accessible && !tree.prunable};
  }
  return branches;
}

function validArgument(value: unknown): value is string {
  return typeof value === 'string' && !!value && !value.startsWith('-') && !/[\0\r\n]/.test(value);
}

export async function validateNewName(root: string, branches: GitBranches, name: string) {
  if (!validArgument(name) || name.includes('@{')) throw new Error('Enter a valid local branch name.');
  if (branches.local.some(branch => branch.name === name)) throw new Error('A local branch with this name already exists.');
  await git(root, ['check-ref-format', '--branch', name]);
}

export async function applyBranchAction(root: string, action: GitBranchAction, run: (args: string[]) => Promise<void>) {
  if (!action || !validArgument(action.name)) throw new Error('Invalid branch name.');
  const branches = await repositoryBranches(root);
  const requireRemoteBranch = (remote: string, name: string) => {
    const group = branches.remotes.find(item => item.name === remote);
    if (!validArgument(remote) || !group || !group.branches.some(item => item.name === name))
      throw new Error('The remote branch is unavailable. Fetch and refresh the branch list.');
  };
  const requireLocal = (name: string) => {
    if (!validArgument(name) || !branches.local.some(branch => branch.name === name))
      throw new Error('The local branch is unavailable. Refresh the branch list.');
  };
  if (action.type !== 'checkout' && action.type !== 'deleteRemote') requireLocal(action.name);
  switch (action.type) {
    case 'pin': {
      if (typeof action.pinned !== 'boolean') throw new Error('Invalid pin state.');
      const key = 'branch.' + action.name + '.revuPinned';
      if (action.pinned) await git(root, ['config', '--local', '--replace-all', key, 'true']);
      else await git(root, ['config', '--local', '--unset-all', key], [0, 5]);
      return;
    }
    case 'switch': break;
    case 'upstream': requireRemoteBranch(action.remote, action.branch); break;
    case 'deleteRemote': requireRemoteBranch(action.remote, action.name); break;
    case 'checkout':
      if (action.remote !== undefined) requireRemoteBranch(action.remote, action.from);
      else requireLocal(action.from);
      await validateNewName(root, branches, action.name);
      break;
    case 'rename': await validateNewName(root, branches, action.newName); break;
    case 'delete':
      if (typeof action.force !== 'boolean') throw new Error('Invalid delete mode.');
      break;
    default: throw new Error('Unknown branch action.');
  }
  await run(branchCommand(action, branches));
}
