import {branchCommand,type GitBranchAction,type GitBranches} from '../shared/gitBranches';
import {formatGitCommand} from '../shared/gitPage';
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
  const missingUpstream=action.type==='upstream'&&(!branches.remotes.some(remote=>remote.name===action.remote)||!action.branch.trim());
  const disabled=busy || duplicate || name!==null&&!name.trim() || missingUpstream || action.type==='rename'&&action.newName===action.name;
  const readonlyArg=(value:string)=>formatGitCommand([value]).slice(4);
  const editName=name!==null&&<input aria-label="New branch name" autoFocus placeholder="New branch name" value={name} spellCheck={false}
    onChange={event=>{
      if(action.type==='checkout')onChange({...action,name:event.target.value});
      if(action.type==='rename')onChange({...action,newName:event.target.value});
    }}/>;

  return <GitDialog title={titles[action.type]} size={action.type==='delete'||action.type==='deleteRemote'?'compact':'form'} busy={busy} onClose={onClose}>
    <div className="git-branch-dialog-body">
      <fieldset className="git-branch-command" data-action={action.type} aria-label="Command preview" disabled={busy}>
        {action.type==='checkout'&&<><code>git checkout -b</code>{editName}<code>{readonlyArg(args[args.length-1])}</code></>}
        {action.type==='rename'&&<><code>{formatGitCommand(args.slice(0,-1))}</code>{editName}</>}
        {action.type==='upstream'&&<><code>git branch --set-upstream-to=</code>
          <span className="git-upstream-inputs"><select aria-label="Remote" value={action.remote}
            onChange={event=>onChange({...action,remote:event.target.value})}>
            {branches.remotes.map(remote=><option key={remote.name}>{remote.name}</option>)}
          </select><code>/</code><input aria-label="Remote branch" value={action.branch} list="git-upstream-branches" spellCheck={false}
            onChange={event=>onChange({...action,branch:event.target.value})} placeholder="Remote branch"/>
            <datalist id="git-upstream-branches">{branches.remotes.find(remote=>remote.name===action.remote)?.branches.map(branch=><option key={branch.name} value={branch.name}/>)}</datalist>
          </span><code>{readonlyArg(action.name)}</code></>}
        {(action.type==='delete'||action.type==='deleteRemote')&&<code>{preview}</code>}
      </fieldset>
      {action.type==='upstream'&&args[1]!=='--set-upstream-to='+action.remote+'/'+action.branch&&<pre className="git-action-preview">{preview}</pre>}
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
