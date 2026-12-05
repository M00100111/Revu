export interface GitLocalBranch {
  worktree?: {path:string; accessible:boolean};
  name: string;
  sha: string;
  startPoint: string;
  pinned: boolean;
  ahead: number | null;
  behind: number | null;
  upstream: { remote: string; branch: string; trackingRef: string | null; sha: string | null } | null;
}

export interface GitRemoteBranch {
  name: string;
  sha: string;
  startPoint: string;
  trackingRef: string;
}

export interface GitBranches {
  current: string | null;
  detachedSha: string | null;
  local: GitLocalBranch[];
  remotes: { name: string; branches: GitRemoteBranch[] }[];
}

export type GitBranchAction =
  | { type: 'switch'; name: string }
  | { type: 'checkout'; name: string; from: string; remote?: string }
  | { type: 'pin'; name: string; pinned: boolean }
  | { type: 'upstream'; name: string; remote: string; branch: string }
  | { type: 'rename'; name: string; newName: string }
  | { type: 'delete'; name: string; force: boolean }
  | { type: 'deleteRemote'; remote: string; name: string };

function remoteStartPoint(branches: GitBranches | undefined, remote: string, name: string) {
  const group = branches?.remotes.find(item => item.name === remote);
  return group?.branches.find(item => item.name === name)?.startPoint ?? remote + '/' + name;
}

export function branchCommand(action: GitBranchAction, branches?: GitBranches): string[] {
  switch (action.type) {
    case 'switch': return ['switch', action.name];
    case 'checkout': {
      const from = action.remote ? remoteStartPoint(branches, action.remote, action.from)
        : branches?.local.find(item => item.name === action.from)?.startPoint ?? action.from;
      return ['checkout', '-b', action.name, from];
    }
    case 'upstream': return ['branch', '--set-upstream-to=' + remoteStartPoint(branches, action.remote, action.branch), action.name];
    case 'rename': return ['branch', '-m', action.name, action.newName];
    case 'delete': return ['branch', action.force ? '-D' : '-d', action.name];
    case 'deleteRemote': return ['push', action.remote, '--delete', 'refs/heads/' + action.name];
    case 'pin': return [];
  }
}
