import type { GitLocalBranch } from './gitBranches';

export interface GitWorktreeCreateRequest {
  mode: 'switch' | 'checkout';
  branch: string;
  destination: string;
  newBranch: string;
}

export function worktreeCreateCommand(request: GitWorktreeCreateRequest, branch: GitLocalBranch) {
  // To attach HEAD, Git expects a short local branch name. For -b the last
  // argument is a start point, so use the unambiguous reference when needed.
  if (request.mode === 'switch') return ['worktree', 'add', request.destination, branch.name];
  const startPoint = branch.name.startsWith('-') ? 'refs/heads/' + branch.name : branch.startPoint;
  return ['worktree', 'add', '-b', request.newBranch, request.destination, startPoint];
}
