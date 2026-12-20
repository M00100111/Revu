import {useEffect, useRef, useState} from 'react';
import {projectRelativePath} from '../shared/citations';
import type {GitWorktree, GitWorktreeAction} from '../shared/gitWorktrees';
import type {Project} from '../shared/types';
import GitDialog, {gitErrorText} from './GitDialog';
import {RowSwitch} from './GitPushDialog';
import Icon from './Icon';
import './GitWorktrees.css';

type EditAction = Exclude<GitWorktreeAction, {type:'unlock'}>;
interface Props {
  projectId:string;
  currentProjectId:string|null;
  projects:Project[];
  onClose:()=>void;
  onOpen:(path:string)=>Promise<void>;
  onChanged:()=>void;
  onAction:(action:GitWorktreeAction)=>Promise<void>;
  notify:(kind:'info'|'error', message:string)=>void;
}

const titles = {prune:'Prune Worktrees', remove:'Remove Worktree', move:'Move Worktree', repair:'Repair Worktree', lock:'Lock Worktree'};

function WorktreeRow({tree, opened, busy, onEdit, onOpen, onUnlock}:{
  tree:GitWorktree; opened:boolean; busy:boolean; onEdit:(action:EditAction)=>void; onOpen:()=>void; onUnlock:()=>void;
}) {
  const {path, accessible, main, bare, locked, prunable} = tree;
  const editable = !main && !bare && !locked && accessible && !prunable;
  return <li className="git-worktree-row" aria-label={path}>
    <div className="git-worktree-details">
      <div className="git-worktree-summary">
        <strong>{bare ? 'Bare repository' : tree.branch || 'Detached HEAD'}</strong>
        {tree.head && <code title={tree.head}>{tree.head.slice(0,7)}</code>}
        {main && <span className="git-worktree-tag">Main</span>}
        {tree.current && <span className="git-worktree-tag">Current</span>}
        {locked && <span className="git-worktree-tag status" title={tree.lockReason || undefined}>Locked</span>}
        {prunable && !locked && <span className="git-worktree-tag status" title={tree.pruneReason || undefined}>Prunable</span>}
      </div>
      <div className="git-worktree-path" title={path}>{path}</div>
    </div>
    <div className="git-worktree-actions">
      <button disabled={busy || !editable} onClick={()=>onEdit({type:'remove',path,force:false})}>Remove</button>
      <button disabled={busy || !editable} onClick={()=>onEdit({type:'move',path,destination:path})}>Move</button>
      {!main && !bare && !locked && (prunable || !accessible) &&
        <button disabled={busy} onClick={()=>onEdit({type:'repair',path,destination:''})}>Repair</button>}
      {!main && !bare && (locked || editable) &&
        <button disabled={busy} onClick={locked ? onUnlock : ()=>onEdit({type:'lock',path,reason:''})}>{locked ? 'Unlock' : 'Lock'}</button>}
      <button disabled={busy || opened || !accessible || bare || prunable} onClick={onOpen}>Open</button>
    </div>
  </li>;
}

function WorktreeConfirmation({projectId, action, tree, projects, busy, error, onChange, onClose, onExecute}:{
  projectId:string; action:EditAction; tree?:GitWorktree; projects:Project[]; busy:boolean; error:string;
  onChange:(action:EditAction)=>void; onClose:()=>void; onExecute:()=>void;
}) {
  const [picking,setPicking] = useState(false);
  const [pickerError,setPickerError] = useState('');
  const [validation,setValidation] = useState<{value:string; error:string|null} | null>(null);
  const isPathAction = action.type === 'move' || action.type === 'repair';
  const destination = isPathAction ? action.destination : '';
  const source = 'path' in action ? action.path : '';
  const needsValidation = isPathAction && !!destination && destination !== source;
  const kind = action.type;
  useEffect(()=>{
    setValidation(null);
    if (!needsValidation || (kind !== 'move' && kind !== 'repair')) return;
    let active = true;
    const timer = window.setTimeout(()=>{
      void window.revu.git.validateWorktreePath(projectId,kind,source,destination)
        .then(error=>{if (active) setValidation({value:destination,error});})
        .catch(error=>{if (active) setValidation({value:destination,error:gitErrorText(error)});});
    },150);
    return ()=>{active=false; window.clearTimeout(timer);};
  },[projectId,kind,source,destination,needsValidation]);
  const validationError = validation?.value === destination ? validation.error : null;
  const pathReady = !isPathAction || (needsValidation && validation?.value === destination && !validation.error);
  const pending = busy || picking;
  const affected = action.type === 'move' || action.type === 'remove'
    ? projects.filter(project=>projectRelativePath(source,project.root) !== undefined) : [];
  async function select() {
    if (!isPathAction) return;
    setPicking(true);
    setPickerError('');
    try {
      const selected = await window.revu.git.chooseWorktreeDirectory(projectId,action.type,destination || source);
      if (selected) onChange({...action,destination:selected});
    } catch (error) { setPickerError(gitErrorText(error)); }
    finally { setPicking(false); }
  }
  const endLabel = action.type === 'move' ? 'New path' : 'Current path';
  return <GitDialog title={titles[action.type]} size="form" busy={pending} onClose={onClose}
    note={action.type === 'remove' && tree?.branch ? 'The local branch will be kept.' : undefined}>
    <div className="git-worktree-form">
      {action.type === 'prune' ? <pre aria-label="Prune preview">{action.preview}</pre> :
        <div className="git-worktree-field">
          <span>{action.type === 'repair' ? 'Registered path' : action.type === 'move' ? 'Old path' : 'Path'}</span>
          <code>{source}</code>
        </div>}
      {action.type === 'remove' && <div className="git-worktree-field"><span>Branch</span><code>{tree?.branch || 'Detached HEAD'}</code></div>}
      {isPathAction && <div className="git-worktree-field">
        <label htmlFor="git-worktree-destination">{endLabel}</label>
        <div className="git-worktree-path-input">
          <input id="git-worktree-destination" autoFocus aria-label={endLabel} value={destination} disabled={pending} spellCheck={false} onChange={event=>{
            setPickerError(''); onChange({...action,destination:event.target.value});
          }}/>
          <button className="git-worktree-select" title={action.type==='move'?'Select parent directory':'Select worktree directory'}
            disabled={pending} onClick={()=>void select()}>Select</button>
        </div>
      </div>}
      {action.type === 'lock' && <label className="git-worktree-field"><span>Reason</span>
        <input aria-label="Reason" autoFocus value={action.reason} disabled={busy} placeholder="Optional"
          onChange={event=>onChange({...action,reason:event.target.value})}/>
      </label>}
      {affected.length > 0 && <div className="git-worktree-field"><span>File projects to close</span>
        <ul>{affected.map(project=><li key={project.id}><code>{project.root}</code></li>)}</ul>
      </div>}
      {action.type === 'remove' && action.force && <p className="git-worktree-warning">Uncommitted changes and untracked files may be deleted.</p>}
      {(error || pickerError || validationError) && <p className="git-error" role="alert">{error || pickerError || validationError}</p>}
    </div>
    <footer>
      {action.type === 'remove' && <div className="git-worktree-force">
        <RowSwitch label="Force" on={action.force} disabled={busy} onClick={()=>onChange({...action,force:!action.force})}/>
      </div>}
      <button className="agent-primary" disabled={pending || !pathReady} onClick={onExecute}>Execute</button>
    </footer>
  </GitDialog>;
}

export default function GitWorktrees({projectId, currentProjectId, projects, onClose, onOpen, onChanged, onAction, notify}:Props) {
  const [trees,setTrees] = useState<GitWorktree[] | null>(null);
  const [action,setAction] = useState<EditAction | null>(null);
  const [error,setError] = useState('');
  const [actionError,setActionError] = useState('');
  const [busy,setBusy] = useState(false);
  const [refresh,setRefresh] = useState(0);
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  useEffect(()=>{
    let active = true;
    setError('');
    void window.revu.git.worktrees(projectId,currentProjectId).then(result=>{if (active) setTrees(result);})
      .catch(error=>{if (active) {setError(gitErrorText(error)); setTrees(null);}});
    return ()=>{active=false;};
  },[projectId,currentProjectId,refresh]);

  function edit(next:EditAction) {setActionError(''); setAction(next);}
  async function perform(task:()=>Promise<void>, confirmation=false) {
    if (running.current) return;
    running.current=true;
    setBusy(true);
    setError('');
    setActionError('');
    try { await task(); }
    catch (error) {
      const message=gitErrorText(error);
      if (!mounted.current) notify('error',message);
      else if (confirmation) setActionError(message);
      else setError(message);
    } finally { running.current=false; if (mounted.current) setBusy(false); }
  }
  function execute(next:GitWorktreeAction) {
    void perform(async()=>{
      await onAction(next);
      if (mounted.current) {setAction(null); setRefresh(value=>value+1);}
      onChanged();
    },next.type !== 'unlock');
  }
  function prune() {
    void perform(async()=>{
      const preview = await window.revu.git.previewWorktreePrune(projectId);
      if (preview.trim()) edit({type:'prune',preview});
      else {notify('info','No worktrees to prune'); setRefresh(value=>value+1);}
    });
  }
  return <>
    <GitDialog title="Worktree" size="push" onClose={onClose} busy={busy}
      headerAction={<button className="icon-button git-worktree-prune" title="Prune" aria-label="Prune" onClick={prune} disabled={busy}>
        <Icon name="clear" size={14}/>
      </button>}>
      {error && <p className="git-error" role="alert">{error} <button disabled={busy} onClick={()=>setRefresh(value=>value+1)}>Refresh</button></p>}
      {!trees && !error && <p className="git-empty">Loading worktrees…</p>}
      {trees && <ul className="git-worktree-list" aria-label="Worktrees">{trees.map(tree=>
        <WorktreeRow key={tree.path} tree={tree} opened={projects.some(project=>projectRelativePath(tree.path,project.root)==='')} busy={busy} onEdit={edit}
          onUnlock={()=>execute({type:'unlock',path:tree.path})}
          onOpen={()=>void perform(async()=>{await onOpen(tree.path); onClose();})}/>
      )}</ul>}
    </GitDialog>
    {action && <WorktreeConfirmation projectId={projectId} action={action} projects={projects}
      tree={'path' in action ? trees?.find(tree=>tree.path === action.path) : undefined}
      busy={busy} error={actionError} onClose={()=>setAction(null)} onChange={edit} onExecute={()=>execute(action)}/>}
  </>;
}
