import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {statusCommandPreview,type GitStatus as RepositoryStatus,type GitStatusAction} from '../shared/gitStatus';
import {gitErrorText} from './GitDialog';
import GitStatusDialog,{type StatusConfirmation} from './GitStatusDialog';
import GitStatusFiles from './GitStatusFiles';
import GitStatusPreview from './GitStatusPreview';
import Icon from './Icon';
import './GitStatus.css';

interface GitStatusProps {
  projectId:string;
  root:string;
  active?:boolean;
  refreshKey:number;
  onOpenFile:(path:string)=>void;
  onReviewFile:(path:string)=>void;
  onOpenPreview:(path:string)=>void;
  onCommitted:(sha:string)=>void;
  onSettings:()=>void;
  onChanged:()=>void;
  notify:(level:'info'|'warning'|'error',message:string)=>void;
}

// A trip to Review unmounts Status. Keep the unsent message with its repository
// so opening a file or switching projects does not clear another draft.
const drafts=new Map<string,string>();
const draftChanges=new EventTarget();
function updateDraft(root:string,text:string){
  if(text)drafts.set(root,text);else drafts.delete(root);
  draftChanges.dispatchEvent(new Event(root));
}

export default function GitStatus({projectId,root,active=true,refreshKey,onOpenFile,onReviewFile,onOpenPreview,onCommitted,onSettings,onChanged,notify}:GitStatusProps) {
  const [status,setStatus]=useState<RepositoryStatus>();
  const [readError,setReadError]=useState('');
  const [attempt,setAttempt]=useState(0);
  const [selected,setSelected]=useState<string|null>(null);
  const [preview,setPreview]=useState<{path:string;anchor:HTMLElement}|null>(null);
  const closePreview=useCallback(()=>setPreview(null),[]);
  const [confirmation,setConfirmation]=useState<StatusConfirmation|null>(null);
  const [failure,setFailure]=useState('');
  const subscribe=useCallback((changed:()=>void)=>{
    draftChanges.addEventListener(root,changed);
    return ()=>draftChanges.removeEventListener(root,changed);
  },[root]);
  const message=useSyncExternalStore(subscribe,()=>drafts.get(root)??'');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const mounted=useRef(false);

  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  useEffect(()=>{
    if(!active){setPreview(null);return;}
    let current=true;
    void window.revu.git.status(projectId).then(data=>{
      if(!current)return;
      setStatus(data);setReadError('');
      setPreview(current=>current && !data.staged.some(file=>file.path===current.path)?null:current);
    }).catch(error=>{if(current)setReadError(gitErrorText(error));});
    return ()=>{current=false;};
  },[projectId,active,refreshKey,attempt]);

  async function execute(action:GitStatusAction) {
    if(running.current || !mounted.current)return;
    running.current=true;setBusy(true);setFailure('');
    try {
      const result=await window.revu.git.statusAction(projectId,action);
      if(action.type==='commit'&&drafts.get(root)===action.message)updateDraft(root,'');
      onChanged();
      if(!mounted.current)return;
      setConfirmation(null);
      if(action.type==='commit') {
        notify('info','Changes committed.');
        if(result.head)onCommitted(result.head);
      } else if(action.type==='clear')notify('info','Changes cleared.');
      else if(action.type==='discard')notify('info','File changes discarded.');
      else if(action.type==='remove')notify('info','File removed.');
      else if(action.type==='ignore')notify('info','File ignored.');
    } catch(error) {
      const reason=gitErrorText(error);
      if(mounted.current) {
        if(confirmation || action.type==='commit')setFailure(reason);
        else notify('error',reason);
      }
      // An earlier step of a compound Clear may already have succeeded.
      onChanged();
    } finally {
      running.current=false;
      if(mounted.current)setBusy(false);
    }
  }
  function request(action:GitStatusAction) {
    if(running.current || !mounted.current || readError)return;
    setFailure('');
    if(action.type==='clear')setConfirmation(action);
    else if(action.type==='remove' || action.type==='discard')setConfirmation({type:action.type,file:action.file});
    else void execute(action);
  }

  const retry=<button type="button" onClick={()=>setAttempt(value=>value+1)}>Retry</button>;
  if(!status)return readError ? <p className="git-error" role="alert">{readError} {retry}</p> : <p className="git-empty">Loading changes…</p>;
  const disabled=busy || !!readError;
  const identity=(status.author.name || 'Name not set')+' <'+(status.author.email || 'Email not set')+'>';
  const commit:GitStatusAction={type:'commit',message};
  const commitBlocked=status.operationInProgress || !!status.conflicts.length;
  const commitHint=status.conflicts.length
    ? status.conflicts.length+' '+(status.conflicts.length===1?'file has':'files have')+' unresolved conflicts.'
    : 'Finish the current Git operation before creating a commit.';
  return <div className="git-status">
    {readError && <p className="git-error" role="alert">{readError} {retry}</p>}
    <div className="git-status-lists" data-panel-scroll>
      <GitStatusFiles status={status} staged busy={disabled} selected={preview?.path??null} onAction={request}
        onSelect={(file,anchor)=>setPreview({path:file.path,anchor})}/>
      <GitStatusFiles status={status} staged={false} busy={disabled} selected={selected} onAction={request}
        onSelect={file=>{setSelected(file.path);onOpenFile(file.path);}} onReview={onReviewFile}/>
    </div>
    <section className="git-commit-box" aria-label="Commit changes">
      <header>{status.author.name && status.author.email
        ? <span className="git-author" title={identity}>{identity}</span>
        : <button type="button" className="git-author" title="Git Settings" onClick={onSettings}>{identity}</button>}
        <button type="button" className="git-commit-button" aria-label="Commit" title={statusCommandPreview(commit,status)}
          disabled={disabled || !message.trim() || !status.staged.length || commitBlocked} onClick={()=>void execute(commit)}>
          <Icon name="gitCommit" size={15}/>Commit
        </button>
      </header>
      <textarea rows={1} aria-label="Commit message" placeholder="Commit message" value={message} disabled={busy}
        onChange={event=>updateDraft(root,event.target.value)}/>
      {commitBlocked && <p className="git-commit-hint" role="status" title={status.conflicts.join('\n')}>{commitHint}</p>}
      {failure && !confirmation && <p className="git-error" role="alert">{failure}</p>}
    </section>
    {confirmation && <GitStatusDialog action={confirmation} status={status} busy={busy} error={failure}
      onChange={action=>{setConfirmation(action);setFailure('');}} onExecute={action=>void execute(action)}
      onClose={()=>{setConfirmation(null);setFailure('');}}/>}
    {active && preview && <GitStatusPreview key={preview.path} projectId={projectId} path={preview.path} anchor={preview.anchor}
      refreshKey={refreshKey} onClose={closePreview} onOpenPreview={onOpenPreview}/>}
  </div>;
}
