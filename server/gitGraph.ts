import {createHash} from 'node:crypto';
import {gitCommitPageSize} from '../shared/gitStatus';
import type {GitGraphBranch, GitGraphPage, GitGraphQuery} from '../shared/gitGraph';
import {currentHead, git} from './git';
import {repositoryBranches} from './gitBranches';

export async function repositoryGraph(root: string, query: GitGraphQuery): Promise<GitGraphPage> {
  const skip = query?.skip ?? 0;
  const count = query?.count ?? gitCommitPageSize;
  if (!query || !['current','all'].includes(query.scope) || typeof query.remotes !== 'boolean' ||
      !Number.isSafeInteger(skip) || skip < 0 || !Number.isSafeInteger(count + 1) || count < 1)
    throw new Error('Invalid history filter.');
  const refs = await repositoryBranches(root);
  const current = refs.local.find(branch => branch.name === refs.current);
  const head = refs.current ? current?.sha ?? null : await currentHead(root);
  const upstream = current?.upstream;
  const labels = new Map<string, GitGraphBranch[]>();
  function label(sha: string, name: string, kind: GitGraphBranch['kind']) {
    const names = labels.get(sha) ?? [];
    names.push({name, kind});
    labels.set(sha, names);
  }
  const isMain = (name:string) => name === 'main' || name === 'master';
  if (head && refs.detachedSha) label(head, 'Detached HEAD', 'detached');
  for (const branch of refs.local) {
    const kind = branch === current ? 'current' : upstream?.remote === '.' && upstream.branch === branch.name ? 'upstream'
      : isMain(branch.name) ? 'local-main' : 'ordinary';
    label(branch.sha, branch.name, kind);
  }
  if (query.remotes) {
    for (const remote of refs.remotes) for (const branch of remote.branches) {
      const kind = upstream?.remote === remote.name && upstream.branch === branch.name ? 'upstream'
        : isMain(branch.name) ? 'remote-main' : remote.name === 'origin' ? 'origin' : 'ordinary';
      label(branch.sha, remote.name + '/' + branch.name, kind);
    }
  }
  const priority: Record<GitGraphBranch['kind'], number> = {detached:0, current:0, upstream:1, 'local-main':2, 'remote-main':3, origin:4, ordinary:5};
  for (const names of labels.values()) names.sort((a,b) => priority[a.kind] - priority[b.kind]);
  const tips = new Set(head ? [head] : []);
  if (query.scope === 'all') for (const sha of labels.keys()) tips.add(sha);
  const version = createHash('sha256').update(JSON.stringify([head, query.scope, query.remotes, [...labels]])).digest('hex');
  if (!tips.size) return {items:[], head, version, more:false};
  // Walk immutable tip IDs. Passing them on stdin avoids the Windows command-line
  // size limit on repositories with many branches, and excludes tags and refs/stash.
  const data = await git(root, ['log', '--stdin', '--topo-order', '--no-decorate', '--no-notes', '--no-show-signature',
    '--skip=' + skip, '--max-count=' + (count + 1), '-z', '--format=%H%x00%h%x00%P%x00%s%x00%an%x00%cI'],
    [0], undefined, Buffer.from([...tips].join('\n') + '\n'));
  const fields = data.toString().split('\0');
  const items: GitGraphPage['items'] = [];
  for (let i = 0; i + 5 < fields.length; i += 6) {
    const [sha, shortSha, parentList, subject, author, date] = fields.slice(i, i + 6);
    items.push({sha, shortSha, parents:parentList ? parentList.split(' ') : [], subject, author, date, branches:labels.get(sha) ?? []});
  }
  const more = items.length > count;
  if (more) items.pop();
  return {items, head, version, more};
}
