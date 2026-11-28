export type GitResetMode = 'soft' | 'mixed' | 'hard' | 'keep';
export type GitCommitAction =
  | {type:'checkout'; sha:string; name:string}
  | {type:'reset'; sha:string; mode:GitResetMode}
  | {type:'revert'; sha:string; autoCommit:boolean; mainline?:number}
  | {type:'cherry-pick'; sha:string; autoCommit:boolean; appendSource:boolean; mainline?:number};

export const commitActionLabels = {
  checkout:'Checkout from this commit', reset:'Reset to this commit', revert:'Revert this commit',
  'cherry-pick':'Cherry-pick this commit', merge:'Merge into current branch', rebase:'Rebase onto this commit',
} as const;

export function commitActionCommand(action:GitCommitAction):string[] {
  switch (action.type) {
    case 'checkout': return ['checkout','-b',action.name,action.sha];
    case 'reset': return ['reset','--'+action.mode,action.sha];
    case 'revert': case 'cherry-pick': {
      const args:string[]=[action.type];
      if (!action.autoCommit) args.push('-n');
      if (action.type==='cherry-pick' && action.autoCommit && action.appendSource) args.push('-x');
      if (action.mainline!==undefined) args.push('-m',String(action.mainline));
      return [...args,action.sha];
    }
  }
}
