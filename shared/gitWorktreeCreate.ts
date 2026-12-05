import type { GitLocalBranch, GitRemoteBranch } from './gitBranches';

export type GitWorktreeBranch = GitLocalBranch | (GitRemoteBranch & {remote:string});
export type GitWorktreeCommit = {sha:string; shortSha:string};
export type GitWorktreeSource = GitWorktreeBranch | GitWorktreeCommit;

export type GitWorktreeCreateRequest = {
  mode: 'switch' | 'checkout' | 'detach';
  destination: string;
  newBranch: string;
} & ({branch:string; remote?:string; track?:boolean; commit?:never}
  | {commit:string; branch?:never; remote?:never; track?:never});

export function worktreeCreateCommand(request: GitWorktreeCreateRequest, source: GitLocalBranch | GitRemoteBranch | GitWorktreeCommit) {
  // To attach HEAD, Git expects a short local branch name. For -b the last
  // argument is a start point, so use the unambiguous reference when needed.
  let startPoint = source.sha;
  if ('startPoint' in source) {
    if (request.mode === 'switch') return ['worktree', 'add', request.destination, source.name];
    startPoint = source.startPoint.startsWith('-')
      ? ('trackingRef' in source ? source.trackingRef : 'refs/heads/' + source.name) : source.startPoint;
  }
  if (request.mode === 'detach') return ['worktree','add','--detach',request.destination,startPoint];
  const tracking = request.remote === undefined ? [] : [request.track ? '--track' : '--no-track'];
  return ['worktree', 'add', ...tracking, '-b', request.newBranch, request.destination, startPoint];
}
