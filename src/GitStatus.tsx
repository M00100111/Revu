import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {statusCommandPreview,type GitStatus as RepositoryStatus,type GitStatusAction} from '../shared/gitStatus';
import {gitErrorText} from './GitDialog';
import {formatGitCommand} from '../shared/gitPage';
import {integrationCommand,operationTitles,type GitIntegrationResult,type GitIntegrationDialogAction,type GitIntegrationAction} from '../shared/gitIntegration';
import GitIntegrationDialog from './GitIntegrationDialog';
import type {GitStashPreview} from '../shared/gitStash';
import GitStash from './GitStash';
import {signalGitIndexChange} from './useGitRefresh';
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
  onStashPreview:(file:GitStashPreview)=>void;
  onOpenPreview:(path:string)=>void;
  onCommitted:(sha:string)=>void;
  onSettings:()=>void;
  onChanged:()=>void;
  headerActions:HTMLElement|null;
  hasUnsavedFile:(path:string)=>boolean;
  onIntegrationResult:(result:GitIntegrationResult)=>void;
  notify:(level:'info'|'warning'|'error',message:string)=>void;
}

// A trip to Review unmounts Status. Keep the unsent message with its repository
// so opening a file or switching projects does not clear another draft.
const drafts=new Map<string,string>();
const draftChanges=new EventTarget();
function updateDraft(root:string,text?:string){
  if(text!==undefined)drafts.set(root,text);else drafts.delete(root);
  draftChanges.dispatchEvent(new Event(root));
}

export default function GitStatus({projectId,root,active=true,refreshKey,onOpenFile,onReviewFile,onOpenPreview,onStashPreview,onCommitted,onSettings,onChanged,headerActions,hasUnsavedFile,onIntegrationResult,notify}:GitStatusProps) {
  const [status,setStatus]=useState<RepositoryStatus>();
  const [readError,setReadError]=useState('');
  const [attempt,setAttempt]=useState(0);
  const [selected,setSelected]=useState<string|null>(null);
  const [preview,setPreview]=useState<{path:string;anchor:HTMLElement}|null>(null);
  const closePreview=useCallback(()=>setPreview(null),[]);
  const [confirmation,setConfirmation]=useState<StatusConfirmation|null>(null);
  const [failure,setFailure]=useState('');
  const [abort,setAbort]=useState<GitIntegrationDialogAction|null>(null);
  const op=status?.operation;
  const draftKey=op?.kind==='merge'?root+'\0'+op.id:root;
  const subscribe=useCallback((changed:()=>void)=>{
    draftChanges.addEventListener(draftKey,changed);
    return ()=>draftChanges.removeEventListener(draftKey,changed);
  },[draftKey]);
  const message=useSyncExternalStore(subscribe,()=>drafts.get(draftKey)??op?.mergeMessage??'');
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
      const mergeKey=data.operation?.kind==='merge'?root+'\0'+data.operation.id:null;
      for(const key of drafts.keys()){
        if(key.startsWith(root+'\0') && key!==mergeKey)drafts.delete(key);
      }
      setStatus(data);setReadError('');
      setPreview(current=>current && !data.staged.some(file=>file.path===current.path)?null:current);
    }).catch(error=>{if(current)setReadError(gitErrorText(error));});
    return ()=>{current=false;};
  },[projectId,root,active,refreshKey,attempt]);

  async function execute(action:GitStatusAction|Extract<GitIntegrationAction,{type:'mergeCommit'|'continue'}>) {
    if(running.current || !mounted.current)return;
    running.current=true;setBusy(true);setFailure('');
    try {
      if(action.type==='mergeCommit'||action.type==='continue'){
        const result=await window.revu.git.integration(projectId,action);
        if(!mounted.current)return;
        if(action.type==='mergeCommit'){updateDraft(draftKey);updateDraft(root);}
        if(result.conflict)notify('warning','Resolve conflicts to continue the '+(result.operation??op?.kind)+'.');
        else if(!result.operation)notify('info',action.type==='mergeCommit'?'Merge committed.':'Operation completed.');
        onIntegrationResult(result);return;
      }
      const result=await window.revu.git.statusAction(projectId,action);
      if(action.type==='commit'&&drafts.get(root)===action.message)updateDraft(root);
      if(action.type==='resolve'||action.type==='stageAll')signalGitIndexChange(projectId);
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
        if(confirmation || action.type==='commit'||action.type==='continue'||action.type==='mergeCommit')setFailure(reason);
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
    if(action.type==='stageAll' && status?.conflicts.some(hasUnsavedFile)){
      notify('warning','Save your conflict resolutions before staging.');return;
    }
    if(action.type==='clear')setConfirmation(action);
    else if(action.type==='remove' || action.type==='discard')setConfirmation({type:action.type,file:action.file});
    else void execute(action);
  }

  const retry=<button type="button" onClick={()=>setAttempt(value=>value+1)}>Retry</button>;
  if(!status)return readError ? <p className="git-error" role="alert">{readError} {retry}</p> : <p className="git-empty">Loading changes…</p>;
  const disabled=busy || !!readError;
  const identity=(status.author.name || 'Name not set')+' <'+(status.author.email || 'Email not set')+'>';
  const continuing=!!op&&op.kind!=='merge';
  const submit:GitStatusAction|GitIntegrationAction=op
    ? op.kind==='merge'?{type:'mergeCommit',message,operationId:op.id}:{type:'continue',kind:op.kind,operationId:op.id}
    :{type:'commit',message};
  const command=submit.type==='commit'?statusCommandPreview(submit,status):
    submit.type==='continue'&&op?.controls?op.controls.continue.map(formatGitCommand).join(' && '):formatGitCommand(integrationCommand(submit));
  const abortPreview=op?.controls?op.controls.abort.map(formatGitCommand).join(' && '):op?formatGitCommand([op.kind,'--abort']):'';
  const commitBlocked=(status.operationInProgress && !op) || !!status.conflicts.length;
  const canSubmit=!disabled && !commitBlocked && (continuing || !!message.trim()&&(op?.kind==='merge'||status.staged.length>0));
  const commitHint=status.conflicts.length
    ? status.conflicts.length+' '+(status.conflicts.length===1?'file has':'files have')+' unresolved conflicts.'
    : 'Finish the current Git operation before creating a commit.';
  return <div className="git-status">
    {readError && <p className="git-error" role="alert">{readError} {retry}</p>}
    <div className="git-status-lists" data-panel-scroll>
      <GitStash onOpenPreview={onStashPreview} projectId={projectId} refreshKey={refreshKey} active={active} headerActions={headerActions} onChanged={onChanged} notify={notify}/>
      <GitStatusFiles status={status} staged busy={disabled} selected={preview?.path??null} onAction={request}
        onSelect={(file,anchor)=>setPreview({path:file.path,anchor})}/>
      <GitStatusFiles status={status} staged={false} busy={disabled} selected={selected} onAction={request}
        blockStageAll={status.conflicts.some(hasUnsavedFile)}
        onSelect={file=>{setSelected(file.path);onOpenFile(file.path);}} onReview={onReviewFile}/>
      {status.conflicts.length>0&&<section className="git-status-group" aria-label="Conflicts">
        <header><h3>Conflicts</h3></header>
        {status.conflicts.map(path=><div className={'git-status-row'+(selected===path?' selected':'')} key={path}>
          <button type="button" className="git-status-file" aria-label={path} title={path}
            onClick={event=>{if(event.detail<2){setSelected(path);onOpenFile(path);}}} onDoubleClick={()=>onReviewFile(path)}>
            <span className="git-file-kind" data-kind="C" title="Conflict">C</span><span className="git-file-path">{path}</span>
          </button>
          <button type="button" className="icon-button" aria-label={'Stage '+path}
            disabled={disabled||hasUnsavedFile(path)} title={hasUnsavedFile(path)?'Save the file before staging.':formatGitCommand(['add','--',path])}
            onClick={()=>request({type:'resolve',path})}><Icon name="gitStage" size={15}/></button>
        </div>)}
      </section>}
    </div>
    <section className="git-commit-box" aria-label="Commit changes">
      <header>{status.author.name && status.author.email
        ? <span className="git-author" title={identity}>{identity}</span>
        : <button type="button" className="git-author" title="Git Settings" onClick={onSettings}>{identity}</button>}
        {op&&<button type="button" className="icon-button" aria-label={'Abort '+operationTitles[op.kind]} title={abortPreview}
          disabled={disabled} onClick={()=>setAbort({type:'abort',kind:op.kind,operationId:op.id,preview:abortPreview})}><Icon name="gitAbort" size={16}/></button>}
        <button type="button" className="git-commit-button" aria-label={continuing?'Continue':'Commit'} title={command}
          disabled={!canSubmit} onClick={()=>void execute(submit)}>
          <Icon name={continuing?'gitContinue':'gitCommit'} size={15}/>{continuing?'Continue':'Commit'}
        </button>
      </header>
      {!continuing&&<textarea rows={1} aria-label="Commit message" placeholder="Commit message" value={message} disabled={busy}
        onChange={event=>updateDraft(draftKey,event.target.value)}/>}
      {commitBlocked && <p className="git-commit-hint" role="status" title={status.conflicts.join('\n')}>{commitHint}</p>}
      {failure && !confirmation && <p className="git-error" role="alert">{failure}</p>}
    </section>
    {abort&&<GitIntegrationDialog projectId={projectId} initial={abort} onClose={()=>setAbort(null)} notify={notify}
      onResult={result=>{if(draftKey!==root)updateDraft(draftKey);setFailure('');onIntegrationResult(result);}}/>}
    {confirmation && <GitStatusDialog action={confirmation} status={status} busy={busy} error={failure}
      onChange={action=>{setConfirmation(action);setFailure('');}} onExecute={action=>void execute(action)}
      onClose={()=>{setConfirmation(null);setFailure('');}}/>}
    {active && preview && <GitStatusPreview key={preview.path} projectId={projectId} path={preview.path} anchor={preview.anchor}
      refreshKey={refreshKey} onClose={closePreview} onOpenPreview={onOpenPreview}/>}
  </div>;
}
