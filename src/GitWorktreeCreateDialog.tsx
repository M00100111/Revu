import {useEffect, useMemo, useRef, useState} from 'react';
import type {GitBranches} from '../shared/gitBranches';
import {formatGitArgument, formatGitCommand, type GitWorktreeCreateResult} from '../shared/gitPage';
import {worktreeCreateCommand, type GitWorktreeSource, type GitWorktreeCreateRequest} from '../shared/gitWorktreeCreate';
import GitDialog, {gitErrorText} from './GitDialog';
import {RowSwitch} from './GitPushDialog';
import './GitWorktreeCreateDialog.css';

type Mode = GitWorktreeCreateRequest['mode'];
interface Props {
  projectId:string;
  root:string;
  source:GitWorktreeSource;
  branches?:GitBranches;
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

export default function GitWorktreeCreateDialog({projectId, root, source, branches, onClose, onCreated}:Props) {
  const windows=/^(?:[a-z]:|\\\\|\/\/)/i.test(root);
  const repo=splitPath(root,windows);
  const remote='remote' in source ? source.remote : undefined;
  const commit='shortSha' in source ? source : undefined;
  const name='name' in source ? source.name : source.shortSha;
  const initialMode=commit || remote!==undefined ? 'detach' : 'switch';
  const [mode,setMode]=useState<Mode>(initialMode);
  const [newBranch,setNewBranch]=useState(remote===undefined ? name+'-new' : name);
  const [track,setTrack]=useState(true);
  const [open,setOpen]=useState(true);
  const [folder,setFolder]=useState<{parent:string} & Partial<Record<Mode,string>>>({parent:repo.parent});
  const checkout=mode==='checkout';
  const suggestedLeaf=(repo.leaf || 'worktree')+'-'+(checkout ? newBranch : name).replaceAll('/','-')+(mode==='detach' ? '-detach' : '');
  const destination=folder.parent+(folder[mode] ?? suggestedLeaf);
  const request=useMemo<GitWorktreeCreateRequest>(()=>({mode,destination,newBranch,
    ...(commit ? {commit:commit.sha} : {branch:name,remote,track:remote!==undefined && checkout ? track : undefined})}),
    [mode,commit,name,remote,destination,newBranch,checkout,track]);
  const [validation,setValidation]=useState<{request:GitWorktreeCreateRequest; error:string|null}>();
  const [attempt,setAttempt]=useState(0);
  const [actionError,setActionError]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const duplicate=checkout && branches?.local.some(item=>item.name===newBranch);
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
  const args=worktreeCreateCommand(request,source);
  const startPoint=args[args.length-1];
  const label=remote===undefined ? name : remote+'/'+name;
  let note='Use the selected local branch';
  if(mode==='detach')note='Detach at '+label;
  if(checkout)note=remote!==undefined && track ? 'Create a branch tracking '+label : 'Create a new branch from '+label;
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
  return <GitDialog title="Worktree" size="worktree" busy={busy} onClose={onClose} note={note} noteTitle={commit?.sha}>
    <div className="git-branch-dialog-body">
      <fieldset className="git-branch-command git-worktree-create-command" aria-label="Command preview" disabled={busy}>
        <div className="git-worktree-command-scroll">
        <code>git {args.slice(0,checkout ? -3 : -2).join(' ')}</code>
        {checkout && <span className="git-worktree-argument"><code>"</code>
          <input className="git-worktree-branch-name" aria-label="New branch name" autoFocus
            value={newBranch} spellCheck={false} onChange={event=>{setActionError('');setNewBranch(event.target.value);}}/>
          <code>"</code></span>}
        <span className="git-worktree-argument">
          <code>"</code>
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
          <code>"</code>
        </span>
        <code className="git-worktree-source" title={startPoint}>{commit?.shortSha ?? formatGitArgument(args,args.length-1)}</code>
        </div>
        <button type="button" className="git-worktree-select" title="Select parent directory" onClick={()=>void selectParent()}>Select</button>
      </fieldset>
      {error && <p className="git-error" role="alert">{error}</p>}
    </div>
    <footer>
      <div className="git-worktree-create-options">
        <div className="model-setting-switch" role="group" aria-label="Mode">
          {([initialMode,'checkout'] as const).map(value=><button type="button" key={value} disabled={busy}
            className={mode===value ? 'active' : ''} aria-pressed={mode===value}
            onClick={()=>{setActionError('');setMode(value);}}>{value==='switch' ? 'Switch' : value==='detach' ? 'Detach' : 'Checkout'}</button>)}
        </div>
        {remote!==undefined && checkout && <RowSwitch label="Track" title="Set the remote branch as upstream"
          on={track} disabled={busy} onClick={()=>{setActionError('');setTrack(!track);}}/>}
        <RowSwitch label="Open" title="Open in File after creation" on={open} disabled={busy} onClick={()=>setOpen(!open)}/>
      </div>
      <button type="button" className="agent-primary" title={preview} disabled={busy || !ready}
        onClick={()=>void execute()}>Execute</button>
    </footer>
  </GitDialog>;
}
