import {useEffect,useRef,useState} from 'react';
import type {GitBranches} from '../shared/gitBranches';
import {commitActionCommand,commitActionLabels,type GitCommitAction,type GitResetMode} from '../shared/gitCommitActions';
import type {GitIntegrationResult} from '../shared/gitIntegration';
import {formatGitCommand} from '../shared/gitPage';
import GitBranchDialog from './GitBranchDialog';
import GitDialog,{gitErrorText} from './GitDialog';
import {useGitExecution} from './GitExecutionDialog';
import './GitCommitActionDialog.css';

interface Props {
  projectId:string; type:GitCommitAction['type']; sha:string; branches:GitBranches;
  parents:{sha:string;shortSha:string;subject:string}[];
  onClose:()=>void; onResult:(result:GitIntegrationResult)=>void;
  notify:(level:'warning'|'info',message:string)=>void;
}

function Choice({label,options,value,disabled,change}:{
  label:string; options:string[]; value:string; disabled:boolean; change:(value:string)=>void;
}) {
  return <div className="git-commit-choice"><span>{label}</span>
    <div className="model-setting-switch" role="group" aria-label={label}>
      {options.map(option=><button type="button" key={option} disabled={disabled} aria-pressed={option===value} data-off={option==='Off'||undefined}
        className={option===value?'active':''} onClick={()=>change(option)}>{option}</button>)}
    </div>
  </div>;
}

export default function GitCommitActionDialog({projectId,type,sha,branches,parents,onClose,onResult,notify}:Props) {
  const [mode,setMode]=useState<GitResetMode>('soft');
  const [name,setName]=useState('');
  const [autoCommit,setAutoCommit]=useState(false);
  const [appendSource,setAppendSource]=useState(true);
  const [parent,setParent]=useState(1);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const {start,visibleId}=useGitExecution();
  const [executionId,setExecutionId]=useState<string>();
  const running=useRef(false),mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const mainline=parents.length>1 ? parent : undefined;
  let action:GitCommitAction;
  switch (type) {
    case 'checkout': action={type,name,sha};break;
    case 'reset': action={type,mode,sha};break;
    case 'revert': action={type,sha,autoCommit,mainline};break;
    case 'cherry-pick': action={type,sha,autoCommit,mainline,appendSource};break;
  }
  const preview=formatGitCommand(commitActionCommand(action));
  async function execute() {
    if (running.current) return;
    running.current=true;setBusy(true);setError('');
    const execution=type==='revert' || type==='cherry-pick'?start(type==='revert'?'Revert':'Cherry-pick',preview,onClose):null;
    setExecutionId(execution?.id);
    try {
      const result=await window.revu.git.commitAction(projectId,action,execution?.id);
      execution?.finish([{status:result.conflict?'Conflict':'Succeeded'}],
        result.conflict?()=>onResult({...result,view:'Status'}):undefined);
      if (!mounted.current && !execution?.projectIsOpen()) return;
      if (result.warning) notify('warning',result.warning);
      else if (result.conflict) notify('warning','Resolve conflicts to continue the '+type+'.');
      else if (type!=='checkout') notify('info',{reset:'Reset',revert:'Revert','cherry-pick':'Cherry-pick'}[type]+' completed.');
      if (mounted.current) onClose();
      onResult(result);
    } catch(error) {
      const command=execution?.fail(error)[0];
      if (command && command.status!=='Failed' && mounted.current) {onClose();notify('warning',gitErrorText(error));}
      else if (mounted.current) setError(gitErrorText(error));
      else if (execution?.projectIsOpen()) notify('warning',gitErrorText(error));
    }
    finally {running.current=false;if (mounted.current) setBusy(false);}
  }
  if(executionId && (busy || visibleId===executionId))return null;
  if (type==='checkout') return <GitBranchDialog action={{type:'checkout',from:sha,name}} checkoutCommit={sha} branches={branches}
    busy={busy} error={error} onClose={onClose} onChange={next=>{if (next.type==='checkout') {setName(next.name);setError('');}}}
    onExecute={()=>void execute()}/>;
  const modes=['Soft','Mixed','Hard','Keep'];
  const selectedParent=parents[parent-1];
  return <GitDialog title={commitActionLabels[type]} size={type==='reset'?'reset':'form'} busy={busy} onClose={onClose}
    note={type==='reset'?'Uncommitted changes to tracked files may be lost.':undefined} noteHidden={mode!=='hard'}>
    <div className="git-commit-action-body">
      <pre className="git-action-preview" aria-label="Command preview"
        data-size-command={type==='reset'?formatGitCommand(commitActionCommand({type,sha,mode:'mixed'})):undefined}>{preview}</pre>
      {error && <p className="git-error" role="alert">{error}</p>}
    </div>
    <footer>
      {type==='reset'&&<Choice label="Mode" options={modes} value={modes.find(option=>option.toLowerCase()===mode)!}
        disabled={busy} change={value=>{setMode(value.toLowerCase() as GitResetMode);setError('');}}/>}
      {type!=='reset' && <div className="git-commit-action-options">
        <Choice label="Auto commit" options={['Off','On']} value={autoCommit?'On':'Off'} disabled={busy}
          change={value=>{setAutoCommit(value==='On');setError('');}}/>
        {type==='cherry-pick' && autoCommit && <Choice label="Append source SHA" options={['Off','On']}
          value={appendSource?'On':'Off'} disabled={busy} change={value=>{setAppendSource(value==='On');setError('');}}/>}
        {mainline!==undefined && <div className="git-parent-choice">
          <Choice label="Mainline parent" options={parents.map((_,i)=>String(i+1))} value={String(parent)}
            disabled={busy} change={value=>{setParent(Number(value));setError('');}}/>
          <span className="git-parent-description" title={selectedParent.sha+' '+selectedParent.subject}>
            <code>{selectedParent.shortSha}</code> {selectedParent.subject}
          </span>
        </div>}
      </div>}
      <button type="button" className="agent-primary" title={preview} disabled={busy} onClick={()=>void execute()}>
        {busy?{reset:'Resetting',revert:'Reverting','cherry-pick':'Cherry-picking'}[type]:'Execute'}
      </button>
    </footer>
  </GitDialog>;
}
