import type {GitFileSnapshot} from './gitCommitPreview';

export interface GitStashEntry {
  index: number;
  sha: string;
  message: string;
  note?: string;
}

export type GitStashPreview = GitFileSnapshot & {entry:GitStashEntry};
export function stashPreviewLabels({path,entry}:GitStashPreview){
  const number='Stash '+entry.index;
  return {name:path.split('/').at(-1)+' · '+(entry.note||number),
    title:[path,number,entry.note].filter(Boolean).join(' · ')};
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
