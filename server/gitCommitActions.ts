import {commitActionCommand,type GitCommitAction} from '../shared/gitCommitActions';
import type {GitIntegrationResult} from '../shared/gitIntegration';
import type {GitCommandRecord} from '../shared/gitPage';
import {currentHead,git} from './git';
import {repositoryBranches,validateNewName} from './gitBranches';
import {commitParents} from './gitCommitObject';
import {inspectGitOperation,readGitOperation} from './gitIntegration';
import {prepareNoCommit,finishNoCommit} from './gitNoCommit';

type Runner=(args:string[])=>Promise<Pick<GitCommandRecord,'status'|'output'>>;

export async function runGitCommitAction(root:string,action:GitCommitAction,run:Runner):Promise<GitIntegrationResult> {
  if (!action || typeof action!=='object') throw new Error('Invalid History action.');
  const [parents,head,state,unmerged]=await Promise.all([commitParents(root,action.sha),currentHead(root),
    inspectGitOperation(root),git(root,['ls-files','-u','-z'])]);
  if (state.inProgress || unmerged.length) throw new Error('Finish the current operation or resolve conflicts before starting another one.');
  switch (action.type) {
    case 'checkout':
      await validateNewName(root,await repositoryBranches(root),action.name);
      break;
    case 'reset':
      if (!['soft','mixed','hard','keep'].includes(action.mode)) throw new Error('Choose a reset mode.');
      break;
    case 'cherry-pick': case 'revert': {
      if (typeof action.autoCommit!=='boolean' || (action.type==='cherry-pick' && typeof action.appendSource!=='boolean'))
        throw new Error('Invalid commit options.');
      const mainline=action.mainline;
      const validParent=mainline!==undefined && Number.isInteger(mainline) && mainline>=1 && mainline<=parents.length;
      if (parents.length>1 ? !validParent : mainline!==undefined)
        throw new Error('Choose a valid mainline parent for the selected merge commit.');
      break;
    }
    default: throw new Error('Unknown History action.');
  }
  const attempt=(action.type==='cherry-pick' || action.type==='revert') && !action.autoCommit
    ? await prepareNoCommit(root,action.type,action.sha,head,parents[(action.mainline ?? 1)-1]) : null;
  const record=await run(commitActionCommand(action));
  const conflict=record.status==='Conflict';
  if (attempt) {
    if (record.status==='Succeeded' && attempt.state.kind==='revert') {
      // Even a clean revert -n can leave REVERT_HEAD. Release it so Status can
      // offer an ordinary Commit with the user's own message.
      // Keep a recoverable Continue/Abort until Git has released the marker.
      await finishNoCommit(root,attempt,true);
      try {await git(root,['revert','--quit']);}
      catch (error) {
        // The reverse patch is already in the index. Return to Status instead
        // of inviting the user to apply it a second time.
        const operation=await readGitOperation(root);
        if (!operation) await finishNoCommit(root,attempt,false);
        return {view:'Status',head:await currentHead(root),conflict:false,operation:operation?.kind ?? null,
          warning:'The changes were applied. '+(error instanceof Error?error.message:String(error))};
      }
    }
    await finishNoCommit(root,attempt,conflict);
  }
  if (!conflict && record.status!=='Succeeded') throw new Error(record.output.trim() || 'Git operation failed.');
  const after=await currentHead(root);
  if (conflict) return {view:'Status',head:after,conflict:true,operation:(await readGitOperation(root))?.kind ?? null};
  const view=action.type==='checkout' || attempt ? 'Status' : action.type==='reset' || head!==after ? 'History' : 'keep';
  return {view,head:after,conflict:false,operation:null};
}
