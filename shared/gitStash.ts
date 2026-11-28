export interface GitStashEntry {
  index: number;
  sha: string;
  message: string;
}

export interface GitStashFile { path: string; status: string }
export type GitStashAction =
  | {type: 'create'; message: string; includeUntracked: boolean}
  | {type: 'apply' | 'pop' | 'drop'; index: number; sha: string}
  | {type: 'clear'; shas: string[]};

export function stashArguments(action: GitStashAction): string[] {
  switch (action.type) {
    case 'create':
      return ['stash', 'push', ...(action.includeUntracked ? ['-u'] : []), ...(action.message ? ['-m', action.message] : [])];
    case 'clear': return ['stash', 'clear'];
    case 'drop': case 'apply': case 'pop': return ['stash', action.type, 'stash@{' + action.index + '}'];
  }
}
