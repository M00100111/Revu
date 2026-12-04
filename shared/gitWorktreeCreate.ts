import type { GitLocalBranch, GitRemoteBranch } from './gitBranches';

export type GitWorktreeBranch = GitLocalBranch | (GitRemoteBranch & {remote:string});

export interface GitWorktreeCreateRequest {
  mode: 'switch' | 'checkout' | 'detach';
  remote?: string;
  track?: boolean;
  branch: string;
  destination: string;
  newBranch: string;
}

export function worktreeCreateCommand(request: GitWorktreeCreateRequest, branch: GitLocalBranch | GitRemoteBranch) {
  // To attach HEAD, Git expects a short local branch name. For -b the last
  // argument is a start point, so use the unambiguous reference when needed.
  if (request.mode === 'switch') return ['worktree', 'add', request.destination, branch.name];
  const startPoint = branch.startPoint.startsWith('-')
    ? ('trackingRef' in branch ? branch.trackingRef : 'refs/heads/' + branch.name) : branch.startPoint;
  if (request.mode === 'detach') return ['worktree','add','--detach',request.destination,startPoint];
  const tracking = request.remote === undefined ? [] : [request.track ? '--track' : '--no-track'];
  return ['worktree', 'add', ...tracking, '-b', request.newBranch, request.destination, startPoint];
}
