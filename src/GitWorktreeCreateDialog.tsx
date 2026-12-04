import {useEffect, useMemo, useRef, useState} from 'react';
import type {GitBranches, GitLocalBranch} from '../shared/gitBranches';
import {formatGitCommand, type GitWorktreeCreateResult} from '../shared/gitPage';
import {worktreeCreateCommand, type GitWorktreeCreateRequest} from '../shared/gitWorktreeCreate';
import GitDialog, {gitErrorText} from './GitDialog';
import {RowSwitch} from './GitPushDialog';
import './GitWorktreeCreateDialog.css';

type Mode = GitWorktreeCreateRequest['mode'];
interface Props {
  projectId:string;
  root:string;
  branch:GitLocalBranch;
  branches:GitBranches;
  onClose:()=>void;
  onCreated:(result:GitWorktreeCreateResult)=>void;
}

// Keep the separator in parent so a drive or filesystem root can be used directly.
function splitPath(path:string, windows:boolean) {
  const slash=Math.max(path.lastIndexOf('/'),windows ? path.lastIndexOf('\\') : -1);
  return {parent:path.slice(0,slash+1), leaf:path.slice(slash+1)};
}

function compactPath(path:string, windows:boolean) {
  const separator=windows ? /[\\/]+/ : /\/+/;
  const parts=(windows ? path.replace(/^[a-z]:/i,'') : path).split(separator).filter(Boolean);
  if(parts.length<=2)return path;
  const slash=windows && path.includes('\\') ? '\\' : '/';
  return '...'+slash+parts.slice(-2).join(slash)+(path.endsWith(slash)?slash:'');
}

export default function GitWorktreeCreateDialog({projectId, root, branch, branches, onClose, onCreated}:Props) {
  const windows=/^(?:[a-z]:|\\\\|\/\/)/i.test(root);
  const repo=splitPath(root,windows);
  const [mode,setMode]=useState<Mode>('switch');
  const [newBranch,setNewBranch]=useState(branch.name+'-new');
  const [open,setOpen]=useState(true);
  const [folder,setFolder]=useState<{parent:string; switch?:string; checkout?:string}>({parent:repo.parent});
  const checkout=mode==='checkout';
  const suggestedLeaf=(repo.leaf || 'worktree')+'-'+(checkout ? newBranch : branch.name).replaceAll('/','-');
  const destination=folder.parent+(folder[mode] ?? suggestedLeaf);
  const request=useMemo<GitWorktreeCreateRequest>(()=>({mode,branch:branch.name,destination,newBranch}),
    [mode,branch.name,destination,newBranch]);
  const [validation,setValidation]=useState<{request:GitWorktreeCreateRequest; error:string|null}>();
  const [attempt,setAttempt]=useState(0);
  const [actionError,setActionError]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const duplicate=checkout && branches.local.some(item=>item.name===newBranch);
  const localError=duplicate ? 'Branch already exists.' : checkout && !newBranch ? 'Enter a new branch name.' : '';
  useEffect(()=>{
    if(localError)return;
    let active=true;
    const timer=window.setTimeout(async()=>{
      try{
        const error=await window.revu.git.validateWorktreeCreate(projectId,request);
        if(active)setValidation({request,error});
      }catch(error){if(active)setValidation({request,error:gitErrorText(error)});}
    },120);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[projectId,request,branches,localError,attempt]);

  const checked=validation?.request===request;
  const error=actionError || localError || (checked ? validation.error : '');
  const ready=!localError && checked && !validation.error;
  const args=worktreeCreateCommand(request,branch);
  const source=args[args.length-1];
  const preview=formatGitCommand(args);

  function editPath(value:string) {
    const {parent,leaf}=splitPath(value,windows);
    setFolder(current=>({...current,parent,[mode]:leaf===suggestedLeaf ? undefined : leaf}));
    setActionError('');
  }
  async function selectParent() {
    if(running.current)return;
    running.current=true;setBusy(true);setActionError('');
    try{
      const selected=await window.revu.git.chooseWorktreeDirectory(projectId,'create',destination || repo.parent+suggestedLeaf);
      if(selected)editPath(selected);
    }catch(error){setActionError(gitErrorText(error));}
    finally{running.current=false;setBusy(false);}
  }
  async function execute() {
    if(running.current || !ready)return;
    running.current=true;setBusy(true);setActionError('');
    try{
      const result=await window.revu.git.createWorktree(projectId,request,open);
      onCreated(result);
    }catch(error){
      setActionError(gitErrorText(error));
      setValidation(undefined);
      setAttempt(value=>value+1);
    }
    finally{running.current=false;setBusy(false);}
  }
  return <GitDialog title="Worktree" size="worktree" busy={busy} onClose={onClose}
    note={checkout ? 'Create a new branch from '+branch.name : 'Use the selected local branch'}>
    <div className="git-branch-dialog-body">
      <fieldset className="git-branch-command git-worktree-create-command" aria-label="Command preview" disabled={busy}>
        <div className="git-worktree-command-scroll">
        <code>{checkout ? 'git worktree add -b' : 'git worktree add'}</code>
        {checkout && <input className="git-worktree-branch-name" aria-label="New branch name" autoFocus
          value={newBranch} spellCheck={false} onChange={event=>{setActionError('');setNewBranch(event.target.value);}}/>}
        <span className="git-worktree-destination">
          {/\s/.test(destination) && <code>"</code>}
          <span className="git-worktree-path-field">
            <input aria-label="Worktree path" title={destination} value={destination} spellCheck={false}
              onMouseDown={event=>{
                const input=event.currentTarget;
                if(event.button===0 && input.ownerDocument.activeElement!==input){
                  event.preventDefault();
                  input.focus();
                }
              }}
              onFocus={event=>{
                const input=event.currentTarget;
                input.setSelectionRange(input.value.length,input.value.length);
                input.scrollLeft=input.scrollWidth;
              }}
              onChange={event=>editPath(event.target.value)}/>
            <span className="git-worktree-path-preview" aria-hidden="true">{compactPath(destination,windows)}</span>
          </span>
          {/\s/.test(destination) && <code>"</code>}
        </span>
        <code className="git-worktree-source" title={source}>{formatGitCommand([source]).slice(4)}</code>
        </div>
        <button type="button" className="git-worktree-select" onClick={()=>void selectParent()}>Select</button>
      </fieldset>
      {error && <p className="git-error" role="alert">{error}</p>}
    </div>
    <footer>
      <div className="git-worktree-create-options">
        <div className="model-setting-switch" role="group" aria-label="Mode">
          {(['switch','checkout'] as const).map(value=><button type="button" key={value} disabled={busy}
            className={mode===value ? 'active' : ''} aria-pressed={mode===value}
            onClick={()=>{setActionError('');setMode(value);}}>{value==='switch' ? 'Switch' : 'Checkout'}</button>)}
        </div>
        <RowSwitch label="Open" title="Open in File after creation" on={open} disabled={busy} onClick={()=>setOpen(!open)}/>
      </div>
      <button type="button" className="agent-primary" title={preview} disabled={busy || !ready}
        onClick={()=>void execute()}>Execute</button>
    </footer>
  </GitDialog>;
}
