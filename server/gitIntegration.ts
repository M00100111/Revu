import {readFile, readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {integrationCommand, type GitIntegrationAction, type GitIntegrationResult, type GitOperation, type GitOperationKind} from '../shared/gitIntegration';
import type {GitCommandRecord} from '../shared/gitPage';
import {currentHead, git} from './git';
import {repositoryBranches} from './gitBranches';
import {commitParents} from './gitCommitObject';
import {inspectNoCommit,controlNoCommit} from './gitNoCommit';

async function optionalText(path: string) {
  try {return await readFile(path, 'utf8');}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

type OperationState = {operation: GitOperation | null; inProgress: boolean};

// These markers live in the individual worktree's Git directory, including in
// linked worktrees. Rebase may temporarily have MERGE_HEAD or CHERRY_PICK_HEAD.
export async function inspectGitOperation(root: string): Promise<OperationState> {
  const dir = (await git(root, ['rev-parse','--absolute-git-dir'])).toString().replace(/\r?\n$/, '');
  const names = new Set(await readdir(dir));
  if (names.has('revu-no-commit.json') && !['rebase-merge','rebase-apply','MERGE_HEAD','sequencer','CHERRY_PICK_HEAD'].some(name=>names.has(name))) {
    const managed=await inspectNoCommit(root,dir);
    if (managed) return {operation:managed,inProgress:true};
  }
  let kind: GitOperationKind;
  let marker: string;
  let original = '';
  let mergeMessage = '';
  let autoCommit = true;
  if (names.has('rebase-merge') || names.has('rebase-apply')) {
    marker = names.has('rebase-merge') ? 'rebase-merge' : 'rebase-apply';
    if (marker === 'rebase-apply' && (await readdir(join(dir, marker))).includes('applying')) {
      return {inProgress:true,operation:null}; // git am
    }
    kind = 'rebase';
    original = (await optionalText(join(dir,marker,'orig-head'))).trim();
  } else if (names.has('MERGE_HEAD')) {
    kind = 'merge'; marker = 'MERGE_HEAD';
    const message = await optionalText(join(dir,'MERGE_MSG'));
    if (message) {
      // -m preserves comment lines. Strip Git's generated conflict list before
      // prefilling the editable message, obeying the repository's comment char.
      mergeMessage = (await git(root, ['stripspace','--strip-comments'], [0], undefined, Buffer.from(message)))
        .toString().trimEnd();
    }
  } else if (names.has('CHERRY_PICK_HEAD') || names.has('REVERT_HEAD') || names.has('sequencer')) {
    const sequence = names.has('sequencer');
    const todo = sequence ? await optionalText(join(dir,'sequencer','todo')) : '';
    if (names.has('CHERRY_PICK_HEAD')) kind = 'cherry-pick';
    else if (names.has('REVERT_HEAD')) kind = 'revert';
    else if (/^pick\s/m.test(todo)) kind = 'cherry-pick';
    else if (/^revert\s/m.test(todo)) kind = 'revert';
    else return {operation:null,inProgress:true};
    marker = sequence ? 'sequencer' : kind === 'revert' ? 'REVERT_HEAD' : 'CHERRY_PICK_HEAD';
    if (sequence) {
      original = (await optionalText(join(dir,marker,'head'))).trim();
      const options = await optionalText(join(dir,marker,'opts'));
      autoCommit = !/^\s*no-commit\s*=\s*(?:true|yes|1|on)\s*$/im.test(options);
    }
  } else return {operation:null,inProgress:false};

  // Keep a MERGE_MSG draft across staging and refreshes, but distinguish two
  // successive attempts to merge the same branch after an abort.
  const stamp = await stat(join(dir,marker),{bigint:true}).catch(error=>{
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (!stamp) return {operation:null,inProgress:false};
  const initialHead = original || await currentHead(root);
  const id = [kind,initialHead,stamp.ino,stamp.birthtimeNs].join(':');
  return {inProgress:true,operation:{kind,id,initialHead,mergeMessage,autoCommit}};
}

export async function readGitOperation(root: string) {
  return (await inspectGitOperation(root)).operation;
}

type Runner = (args: string[]) => Promise<Pick<GitCommandRecord,'status'|'output'>>;

export async function runGitIntegration(root: string, action: GitIntegrationAction, run: Runner): Promise<GitIntegrationResult> {
  if (!action || typeof action !== 'object') throw new Error('Invalid Git integration action.');
  const [state, head, unmerged] = await Promise.all([
    inspectGitOperation(root), currentHead(root), git(root,['ls-files','-u','-z']),
  ]);
  const previous = state.operation;
  let startPoint: string | undefined;
  if (action.type === 'abort' || action.type === 'continue' || action.type === 'mergeCommit') {
    const kind = action.type === 'mergeCommit' ? 'merge' : action.kind;
    if (!previous || kind !== previous.kind || action.operationId !== previous.id)
      throw new Error('The operation changed. Refresh Status and retry.');
    if (action.type !== 'abort' && unmerged.length) throw new Error('Resolve and stage all conflicts before continuing.');
    if (action.type === 'continue' && kind === 'merge') throw new Error('Commit the resolved merge from Status.');
    if (action.type === 'mergeCommit' && (typeof action.message !== 'string' || !action.message.trim() || action.message.includes('\0')))
      throw new Error('Enter a commit message.');
    if (previous.controls && (action.type==='abort' || action.type==='continue')) {
      await controlNoCommit(root,action.type,previous,run);
      return {view:'Status',head:await currentHead(root),conflict:false,operation:null};
    }
  } else {
    if (state.inProgress || unmerged.length) throw new Error('Finish the current operation or resolve conflicts before starting another one.');
    if (action.type === 'merge' || action.type === 'rebase') {
      if (action.targetKind==='commit') {
        await commitParents(root,action.target);
        startPoint=action.target;
      } else {
        const branches = await repositoryBranches(root);
        const selected = branches.local.find(branch => branch.name === action.target);
        if (!selected) throw new Error('The local branch is unavailable. Refresh the branch list.');
        startPoint = selected.startPoint.startsWith('-') ? 'refs/heads/' + selected.name : selected.startPoint;
      }
    }
  }
  const record = await run(integrationCommand(action, startPoint));
  if (record.status !== 'Conflict' && record.status !== 'Succeeded') {
    if ((action.type === 'merge' || action.type === 'pull') && action.mode === 'ff' && /not possible to fast-forward/i.test(record.output)) {
      throw new Error(action.type === 'merge'
        ? 'Branches have diverged. Choose another merge mode.'
        : 'Branches have diverged. Choose Rebase or Merge to continue.');
    }
    throw new Error(record.output.trim() || 'Git operation failed.');
  }
  const [after, operation] = await Promise.all([currentHead(root),readGitOperation(root)]);
  const conflict = record.status === 'Conflict';
  const changed = after && after !== (previous ? previous.initialHead : head);
  const view = conflict || operation || action.type === 'abort' || previous?.autoCommit === false
    ? 'Status' : changed ? 'History' : 'keep';
  return {view, head:after, conflict, operation:operation?.kind ?? null};
}
