import {useEffect,useRef,useState} from 'react';
import {formatGitCommand} from '../shared/gitPage';
import {integrationCommand,operationTitles,type GitIntegrationAction,type GitIntegrationDialogAction,type GitIntegrationResult} from '../shared/gitIntegration';
import GitDialog,{gitErrorText} from './GitDialog';
import {useGitExecution} from './GitExecutionDialog';
import './GitIntegrationDialog.css';

const pullModes = [{id:'ff',label:'Fast-forward'},{id:'rebase',label:'Rebase'},{id:'merge',label:'Merge'}] as const;
const mergeModes = [{id:'default',label:'Default'},{id:'ff',label:'Fast-forward'},{id:'commit',label:'With Commit'}] as const;

export default function GitIntegrationDialog({projectId,initial,onClose,onResult,notify}:{
  projectId:string;initial:GitIntegrationDialogAction;onClose:()=>void;
  onResult:(result:GitIntegrationResult)=>void;notify:(level:'warning'|'info',message:string)=>void;
}){
  const [pullMode,setPullMode]=useState<(typeof pullModes)[number]['id']>('ff');
  const [mergeMode,setMergeMode]=useState<(typeof mergeModes)[number]['id']>('default');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const {start,visibleId}=useGitExecution();
  const [executionId,setExecutionId]=useState<string>();
  const running=useRef(false),mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  let action:GitIntegrationAction;
  switch(initial.type){
    case 'pull':action={type:'pull',mode:pullMode};break;
    case 'merge':action={type:'merge',target:initial.target,targetKind:initial.targetKind,mode:mergeMode};break;
    case 'rebase':action={type:'rebase',target:initial.target,targetKind:initial.targetKind};break;
    case 'abort':action=initial;break;
  }
  const title=initial.type==='abort'?'Abort '+operationTitles[initial.kind]:initial.type==='pull'?'Pull':operationTitles[initial.type];
  const executing={pull:'Pulling',merge:'Merging',rebase:'Rebasing',abort:'Aborting'}[initial.type];
  const preview=(initial.type==='abort' && initial.preview) ||
    formatGitCommand(integrationCommand(action,'startPoint' in initial?initial.startPoint:undefined));

  async function execute(){
    if(running.current)return;
    running.current=true;setBusy(true);setError('');
    const execution=initial.type==='abort'?null:start(title,preview,onClose);
    setExecutionId(execution?.id);
    try{
      const result=await window.revu.git.integration(projectId,action,execution?.id);
      execution?.finish([{status:result.conflict?'Conflict':'Succeeded'}],
        result.conflict?()=>onResult({...result,view:'Status'}):undefined);
      if(!mounted.current && !execution?.projectIsOpen())return;
      if(result.conflict)notify('warning',result.operation?'Resolve conflicts to continue the '+result.operation+'.':'Resolve conflicts in Status.');
      else if(initial.type!=='abort')notify('info',result.operation?'Continue the '+result.operation+' in Status.':title+' completed.');
      if(mounted.current)onClose();
      onResult(result);
    }catch(error){
      const command=execution?.fail(error)[0];
      if(command && command.status!=='Failed' && mounted.current){onClose();notify('warning',gitErrorText(error));}
      else if(mounted.current)setError(gitErrorText(error));
      else if(execution?.projectIsOpen())notify('warning',gitErrorText(error));
    }finally{
      running.current=false;if(mounted.current)setBusy(false);
    }
  }

  if(executionId && (busy || visibleId===executionId))return null;
  return <GitDialog title={title} size={initial.type==='merge'?'merge':'compact'} onClose={onClose} busy={busy}>
    <div className="git-integration-body">
      <pre className="git-action-preview" aria-label="Command preview"
        data-size-command={initial.type==='merge'?formatGitCommand(integrationCommand({type:'merge',target:initial.target,mode:'ff'},initial.startPoint)):undefined}>{preview}</pre>
      {error&&<p className="git-error" role="alert">{error}</p>}
    </div>
    <footer>
      {(initial.type==='merge'||initial.type==='pull')&&<div className="git-integration-mode">
        <span>Mode</span><div className="model-setting-switch" role="group" aria-label="Mode">
          {initial.type==='merge'?mergeModes.map(mode=><button type="button" key={mode.id} disabled={busy} className={mergeMode===mode.id?'active':''}
            aria-pressed={mergeMode===mode.id} onClick={()=>{setMergeMode(mode.id);setError('');}}>{mode.label}</button>):
          pullModes.map(mode=><button type="button" key={mode.id} disabled={busy} className={pullMode===mode.id?'active':''}
            aria-pressed={pullMode===mode.id} onClick={()=>{setPullMode(mode.id);setError('');}}>{mode.label}</button>)}
        </div>
      </div>}
      <button type="button" disabled={busy} className="agent-primary" title={preview} onClick={()=>void execute()}>{busy?executing:'Execute'}</button>
    </footer>
  </GitDialog>;
}
