import {useCallback,useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {formatGitCommand} from '../shared/gitPage';
import {stashArguments,type GitStashAction,type GitStashEntry,type GitStashPreview} from '../shared/gitStash';
import GitDialog,{gitErrorText} from './GitDialog';
import GitChunkPreview,{ViewFileButton} from './GitChunkPreview';
import GitDiffBubble from './GitDiffBubble';
import Icon from './Icon';
import './GitStash.css';

function useStashQuery<T>(read:()=>Promise<T>,active=true,revision=0){
  const [value,setValue]=useState<T>();
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!active)return;
    let live=true;
    void read().then(result=>{
      if(live){setValue(result);setError('');}
    }).catch(issue=>{if(live)setError(gitErrorText(issue));});
    return ()=>{live=false;};
  },[read,active,revision,retry]);
  return {value,error,retry:()=>setRetry(n=>n+1)};
}

function ReadError({message,retry}:{message:string;retry:()=>void}){
  return <p className="git-error" role="alert">{message} <button type="button" onClick={retry}>Retry</button></p>;
}

type OpenPreview=(file:GitStashPreview)=>void;

function StashFileDiff({projectId,entry,path,anchor,onClose,onOpenPreview}:{
  projectId:string;entry:GitStashEntry;path:string;anchor:HTMLElement;onClose:()=>void;onOpenPreview:OpenPreview;
}){
  const read=useCallback(()=>window.revu.git.stashFilePreview(projectId,entry.sha,path),[projectId,entry.sha,path]);
  const {value:file,error,retry}=useStashQuery(read);
  return <GitDiffBubble anchor={anchor} label="Stash diff" onClose={onClose}>
    <header><span title={path}>{path}</span><ViewFileButton disabled={!file||!!file.reason}
      onClick={()=>{if(file){onClose();onOpenPreview({...file,entry});}}}/></header>
    {error?<ReadError message={error} retry={retry}/>:!file?<p className="git-empty">Loading diff…</p>:
      file.diffMessage?<p className="git-empty">{file.diffMessage}</p>:<GitChunkPreview path={path} preview={file}/>}
  </GitDiffBubble>;
}

function StashContents({projectId,entry,onOpenPreview}:{projectId:string;entry:GitStashEntry;onOpenPreview:OpenPreview}){
  const list=useCallback(()=>window.revu.git.stashFiles(projectId,entry.sha),[projectId,entry.sha]);
  const {value:files,error,retry}=useStashQuery(list);
  const [preview,setPreview]=useState<{path:string;anchor:HTMLButtonElement}|null>(null);
  const close=useCallback(()=>setPreview(null),[]);
  return <div className="git-stash-folder">
    <p className="git-stash-message">{entry.message}</p>
    {error ? <ReadError message={error} retry={retry}/>
      : !files ? <p className="git-empty">Loading files…</p>
      : !files.length ? <p className="git-empty">No file changes</p>
      : files.map(file=><button type="button" key={file.path} className="git-status-file" aria-label={file.path} title={file.path}
        onClick={event=>setPreview({path:file.path,anchor:event.currentTarget})}>
        <span className="git-file-kind" data-kind={file.status}>{file.status}</span><span className="git-file-path">{file.path}</span>
      </button>)}
    {preview&&<StashFileDiff key={preview.path} projectId={projectId} entry={entry} onOpenPreview={onOpenPreview} {...preview} onClose={close}/>}
  </div>;
}

type DialogState={action:GitStashAction;message?:string};

function StashDialog({dialog,busy,error,onChange,onClose,onExecute}:{
  dialog:DialogState;busy:boolean;error:string;onChange:(action:GitStashAction)=>void;onClose:()=>void;onExecute:()=>void;
}){
  const {action}=dialog;
  const restoring=action.type==='apply'||action.type==='pop';
  const title=action.type==='create'?'Stash':action.type==='clear'?'Clear All Stashes':restoring?'Restore Stash':'Drop Stash';
  const preview=formatGitCommand(stashArguments(action));
  const options=action.type==='create'?['Exclude','Include']:['Apply','Pop'];
  const note=action.type==='clear'
    ? action.shas.length+(action.shas.length===1?' stash':' stashes')
    : dialog.message;
  return <GitDialog title={title} note={note} size={action.type==='create'?'stash':'compact'} busy={busy} onClose={onClose}>
    <div className="git-status-confirm">
      {action.type==='create'?<div className="git-stash-create-preview" aria-label="Command preview">
        <code>git stash push {action.includeUntracked?'-u ':''}-m "</code>
        <input aria-label="Message" placeholder="Message" value={action.message} autoFocus disabled={busy}
          onChange={event=>onChange({...action,message:event.target.value})}/><code>"</code>
      </div>:<pre className="git-action-preview">{preview}</pre>}
      {error&&<p className="git-error" role="alert">{error}</p>}
    </div>
    <footer>
      {(action.type==='create'||restoring)&&<div className="git-stash-mode"><span>{restoring?'Mode':'Untracked files'}</span>
        <div className="model-setting-switch" role="group" aria-label={restoring?'Mode':'Untracked files'}>
          {options.map(label=>{
            const checked=action.type==='create'?action.includeUntracked===(label==='Include'):action.type===label.toLowerCase();
            return <button key={label} type="button" aria-pressed={checked} className={checked?'active':''} disabled={busy}
              onClick={()=>{if(action.type==='create')onChange({...action,includeUntracked:label==='Include'});
                else if(restoring)onChange({...action,type:label==='Apply'?'apply':'pop'});}}>{label}</button>;
          })}
        </div>
      </div>}
      <button type="button" className="agent-primary" title={preview} disabled={busy} onClick={onExecute}>Execute</button>
    </footer>
  </GitDialog>;
}

interface Props {
  projectId:string;refreshKey:number;active:boolean;headerActions:HTMLElement|null;
  onOpenPreview:OpenPreview;onChanged:()=>void;notify:(level:'info'|'warning'|'error',message:string)=>void;
}

export default function GitStash({projectId,refreshKey,active,headerActions,onChanged,notify,onOpenPreview}:Props){
  const read=useCallback(()=>window.revu.git.stashes(projectId),[projectId]);
  const {value:entries,error:readError,retry}=useStashQuery(read,active,refreshKey);
  const [selection,setSelection]=useState<GitStashEntry|null>(null);
  const [dialog,setDialog]=useState<DialogState|null>(null);
  const [failure,setFailure]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const open=(action:GitStashAction,message?:string)=>{setFailure('');setDialog({action,message});};
  const selected=entries?.find(entry=>entry.index===selection?.index&&entry.sha===selection.sha)
    ??entries?.find(entry=>entry.sha===selection?.sha)??entries?.[0];
  async function execute(){
    if(!dialog||running.current)return;
    running.current=true;setBusy(true);setFailure('');
    try{
      const result=await window.revu.git.stashAction(projectId,dialog.action);
      setDialog(null);
      if(dialog.action.type==='create')setSelection(null);
      if(result==='Conflict')notify('warning','Resolve stash conflicts in Status.');
      else {
        const messages={create:'Stash completed.',clear:'Stashes cleared.',drop:'Stash dropped.',apply:'Stash applied.',pop:'Stash restored.'};
        notify('info',messages[dialog.action.type]);
      }
    }catch(error){setFailure(gitErrorText(error));}
    finally{running.current=false;setBusy(false);onChanged();}
  }
  if(!active)return null;
  const create=<button className="icon-button" type="button" aria-label="Create stash" title="git stash"
    onClick={()=>open({type:'create',message:'',includeUntracked:true})}><Icon name="gitStash" size={15}/></button>;
  return <>
    {readError&&<ReadError message={readError} retry={retry}/>}
    {selected&&entries?<section className="git-status-group git-stash-group" aria-label="Stash entries">
      <header><h3>Stash</h3>
        <button className="icon-button" type="button" aria-label="Clear all stashes" title="git stash clear"
          onClick={()=>open({type:'clear',shas:entries.map(entry=>entry.sha)})}><Icon name="clear" size={15}/></button>{create}
      </header>
      <div className="git-stash-strip">
        <div className="git-stash-tabs" role="group" aria-label="Stash records" data-panel-scroll>
          {entries.map(entry=><button key={entry.index+':'+entry.sha} type="button" aria-pressed={selected===entry}
            title={entry.message} onClick={()=>setSelection(entry)}>{entry.index}</button>)}
        </div>
        {(['drop','pop'] as const).map(type=><button key={type} type="button" className="icon-button"
          aria-label={type==='drop'?'Drop':'Pop'} title={'git stash '+type+' stash@{'+selected.index+'}'}
          onClick={()=>open({type,index:selected.index,sha:selected.sha},selected.note)}>
          <Icon name={type==='drop'?'gitStashDrop':'gitPop'} size={14}/></button>)}
      </div>
      <StashContents key={selected.sha} projectId={projectId} entry={selected} onOpenPreview={onOpenPreview}/>
    </section>:headerActions&&entries&&createPortal(create,headerActions)}
    {dialog&&<StashDialog dialog={dialog} busy={busy} error={failure} onClose={()=>setDialog(null)}
      onChange={action=>{setFailure('');setDialog({...dialog,action});}} onExecute={()=>void execute()}/>}
  </>;
}
