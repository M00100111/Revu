export type GitOperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert';
export interface GitOperation {
  kind: GitOperationKind;
  id: string;
  initialHead: string | null;
  mergeMessage: string;
  autoCommit: boolean;
  controls?: {continue:string[][]; abort:string[][]};
}

interface OperationControl {kind: GitOperationKind; operationId: string}

export type GitIntegrationAction =
  | {type: 'pull'; mode: 'ff' | 'rebase' | 'merge'}
  | {type: 'merge'; target: string; targetKind?:'commit'; mode: 'default' | 'ff' | 'commit'}
  | {type: 'rebase'; target: string; targetKind?:'commit'}
  | ({type: 'continue'} & OperationControl)
  | ({type: 'abort'} & OperationControl)
  | {type: 'mergeCommit'; message: string; operationId: string};

export type GitIntegrationDialogAction =
  | {type: 'pull'}
  | {type: 'merge' | 'rebase'; target: string; startPoint?: string; targetKind?:'commit'}
  | (Extract<GitIntegrationAction, {type: 'abort'}> & {preview?:string});

export interface GitIntegrationResult {
  view: 'keep' | 'Status' | 'History';
  head: string | null;
  conflict: boolean;
  operation: GitOperationKind | null;
  warning?: string;
}

export const operationTitles: Record<GitOperationKind, string> = {
  merge:'Merge', rebase:'Rebase', 'cherry-pick':'Cherry-pick', revert:'Revert',
};

export function integrationCommand(action: GitIntegrationAction, startPoint?: string): string[] {
  switch (action.type) {
    case 'pull':
      switch (action.mode) {
        case 'ff': return ['pull','--ff-only'];
        case 'rebase': return ['pull','--rebase'];
        case 'merge': return ['pull','--no-rebase'];
      }
      break;
    case 'merge': {
      const target = startPoint ?? action.target;
      switch (action.mode) {
        case 'default': return ['merge', target];
        case 'ff': return ['merge', '--ff-only', target];
        case 'commit': return ['merge', '--no-ff', target];
      }
      break;
    }
    case 'rebase': return ['rebase', startPoint ?? action.target];
    case 'abort': case 'continue': return [action.kind, '--' + action.type];
    case 'mergeCommit': return ['commit', '-m', action.message];
  }
  throw new Error('Invalid Git integration mode.');
}
