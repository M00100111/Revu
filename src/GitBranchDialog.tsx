import {branchCommand,type GitBranchAction,type GitBranches} from '../shared/gitBranches';
import AgentSelect from './AgentSelect';
import {formatGitArgument,formatGitCommand} from '../shared/gitPage';
import GitDialog from './GitDialog';

export type BranchDialogAction=Extract<GitBranchAction,{type:'checkout'|'upstream'|'rename'|'delete'|'deleteRemote'}>;
const titles={checkout:'Checkout',upstream:'Upstream',rename:'Rename',delete:'Delete',deleteRemote:'Delete'};

export default function GitBranchDialog({action,branches,busy,error,onChange,onClose,onExecute,checkoutCommit}:{
  action:BranchDialogAction; branches:GitBranches; busy:boolean; error:string;
  checkoutCommit?:string;
  onChange:(action:BranchDialogAction)=>void; onClose:()=>void; onExecute:(action:BranchDialogAction)=>void;
}){
  const args=action.type==='checkout' && checkoutCommit ? ['checkout','-b',action.name,checkoutCommit] : branchCommand(action,branches);
  const preview=formatGitCommand(args);
  const name=action.type==='rename'?action.newName:action.type==='checkout'?action.name:null;
  const duplicate=name!==null && branches.local.some(branch=>branch.name===name) &&
    (action.type!=='rename'||name!==action.name);
  const candidates=action.type==='upstream' ? branches.remotes.find(item=>item.name===action.remote)?.branches ?? [] : [];
  const missingUpstream=action.type==='upstream'&&!candidates.some(item=>item.name===action.branch);
  const disabled=busy || duplicate || name!==null&&!name.trim() || missingUpstream || action.type==='rename'&&action.newName===action.name;
  const editName=name!==null&&<input aria-label="New branch name" autoFocus placeholder="New branch name" value={name} spellCheck={false}
    onChange={event=>{
      if(action.type==='checkout')onChange({...action,name:event.target.value});
      if(action.type==='rename')onChange({...action,newName:event.target.value});
    }}/>;

  return <GitDialog title={titles[action.type]} size={action.type==='delete'||action.type==='deleteRemote'?'compact':action.type==='upstream'?'upstream':'form'} busy={busy} onClose={onClose}>
    <div className="git-branch-dialog-body">
      <fieldset className="git-branch-command" data-action={action.type} aria-label="Command preview" disabled={busy}>
        {action.type==='checkout'&&<><code>git checkout -b "</code>{editName}<code>" {formatGitArgument(args,3)}</code></>}
        {action.type==='rename'&&<><code>git branch -m {formatGitArgument(args,2)}</code>
          <span className="git-rename-input"><code>"</code>{editName}<code>"</code></span></>}
        {action.type==='upstream'&&<><code>git branch --set-upstream-to=</code>
          <div className="git-upstream-inputs">
            <AgentSelect placeholder="Remote" value={action.remote} placement="auto" fitMenu compact showCheck={false} disabled={busy}
              groups={[{options:branches.remotes.map(({name})=>({value:name,label:name}))}]}
              onChange={remote=>{if(remote!==action.remote)onChange({...action,remote,branch:''});}}/>
            <code>/</code>
            <AgentSelect key={action.remote} placeholder="Remote branch" value={action.branch} placement="auto" fitMenu showCheck={false}
              searchPlaceholder="Search remote branches" disabled={busy}
              groups={[{options:candidates.map(({name})=>({value:name,label:name}))}]}
              onChange={branch=>onChange({...action,branch})}/>
          </div><code>{formatGitArgument(args,2)}</code></>}
        {(action.type==='delete'||action.type==='deleteRemote')&&<code>{preview}</code>}
      </fieldset>
      {action.type==='upstream'&&!missingUpstream&&args[1]!=='--set-upstream-to='+action.remote+'/'+action.branch&&<pre className="git-action-preview">{preview}</pre>}
      {duplicate&&<p className="git-error" role="alert">A local branch with this name already exists.</p>}
      {error&&<p className="git-error" role="alert">{error}</p>}
    </div>
    <footer>
      {action.type==='delete'&&<div className="git-branch-mode"><span>Mode</span>
        <div className="model-setting-switch" role="group" aria-label="Mode">
          {(['Safe','Force'] as const).map(mode=>{
            const selected=action.force===(mode==='Force');
            return <button key={mode} type="button" disabled={busy} aria-pressed={selected} className={selected?'active':''}
              onClick={()=>onChange({...action,force:mode==='Force'})}>{mode}</button>;
          })}
        </div>
      </div>}
      <button type="button" className="agent-primary" disabled={disabled} title={preview} onClick={()=>onExecute(action)}>Execute</button>
    </footer>
  </GitDialog>;
}
