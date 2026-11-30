import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {GitCommandRecord} from '../shared/gitPage';
import GitDialog, {gitErrorText} from './GitDialog';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';

function CommandStatus({record}:{record:GitCommandRecord}) {
  return <span className="git-command-status" data-status={record.status}>{record.status}</span>;
}

function GitOutput({record}:{record:GitCommandRecord}) {
  const output=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  useLayoutEffect(()=>{
    const element=output.current;
    if(element && follow.current) element.scrollTop=element.scrollHeight;
  },[record.output,record.steps]);
  return <div ref={output} className="git-command-output" data-panel-scroll tabIndex={0}
    onScroll={({currentTarget})=>{follow.current=currentTarget.scrollHeight-currentTarget.clientHeight-currentTarget.scrollTop<=2;}}>
    {record.steps?.length ? record.steps.map((step,index)=><section className="git-command-step" key={index}>
      <div><code>{step.command}</code><span className="git-command-status" data-status={step.status}>{step.status}</span></div>
      {step.status!=='Not run' && <pre>{step.output || (step.status==='Running'?'Waiting for output…':'No output')}</pre>}
    </section>) : record.output || (record.status==='Running'?'Waiting for output…':'No output')}
    {record.steps?.length && record.status==='Failed' && record.steps.every(step=>step.status==='Not run') ? record.output : null}
  </div>;
}

function CommandRow({record}:{record:GitCommandRecord}) {
  const [open,setOpen]=useState(false);
  const date=new Date(record.startedAt);
  return <div className="git-command-row">
    <button className="git-command-summary" onClick={()=>setOpen(!open)} aria-expanded={open}>
      <Icon name="down" size={12}/><code title={record.command}>{record.command}</code>
      {record.source==='auto' && <small className="git-command-source">Auto</small>}
      <time dateTime={date.toISOString()} title={date.toLocaleString()}>{date.toLocaleTimeString([], {hour12:false})}</time>
      <CommandStatus record={record}/>
    </button>
    {open && <GitOutput record={record}/>}
  </div>;
}

function mergeRecords(newer:GitCommandRecord[], older:GitCommandRecord[], limit:number) {
  const byId=new Map(older.map(record=>[record.id,record]));
  for(const record of newer) byId.set(record.id,record);
  return [...byId.values()].sort((a,b)=>b.startedAt-a.startedAt).slice(0,limit);
}

export default function GitCommandHistory({projectId,root,limit}:{projectId:string;root:string;limit:number}) {
  const [records,setRecords]=useState<GitCommandRecord[]>([]);
  const [latest,setLatest]=useState<GitCommandRecord|null>(null);
  const [pinned,setPinned]=useState<GitCommandRecord|null>(null);
  const [open,setOpen]=useState(false);
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  const footer=useRef<HTMLElement>(null);
  const panelWindow=usePanelWindow();
  useEffect(()=>{
    let active=true;
    const duringLoad=new Map<string,GitCommandRecord>();
    let loading=true;
    setError('');
    const unsubscribe=window.revu.git.onCommand(record=>{
      if(record.root!==root)return;
      if(loading)duringLoad.set(record.id,record);
      setRecords(items=>mergeRecords([record],items,limit));
      if(record.source==='manual')setLatest(previous=>!previous || record.startedAt>=previous.startedAt ? record : previous);
      setPinned(previous=>previous?.id===record.id?record:previous);
    });
    void Promise.all([window.revu.git.history(projectId),window.revu.git.latestManual(projectId)]).then(([history,manual])=>{
      if(!active)return;
      const merged=mergeRecords([...duringLoad.values()],history,limit);
      setRecords(merged);
      const recent=merged.find(record=>record.source==='manual');
      setLatest(recent && (!manual || recent.startedAt>=manual.startedAt)?recent:manual);
    }).catch(error=>{if(active)setError(gitErrorText(error));}).finally(()=>{loading=false;duringLoad.clear();});
    return ()=>{active=false;unsubscribe();};
  },[projectId,root,limit,attempt]);
  const showingPopover=!!pinned;
  useEffect(()=>{
    if(!showingPopover)return;
    const outside=(event:PointerEvent)=>{if(!footer.current?.contains(event.target as Node))setPinned(null);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setPinned(null);};
    panelWindow.addEventListener('pointerdown',outside);
    panelWindow.addEventListener('keydown',escape);
    return ()=>{panelWindow.removeEventListener('pointerdown',outside);panelWindow.removeEventListener('keydown',escape);};
  },[showingPopover,panelWindow]);
  return <footer ref={footer} className="git-command-footer">
    <button className="icon-button" aria-label="Git Command History" title="Git Command History" onClick={()=>{setPinned(null);setOpen(true);}}>
      <Icon name="gitTerminal" size={17}/>
    </button>
    {latest && <button className="git-last-command" title={latest.command} aria-expanded={pinned?.id===latest.id}
      onClick={()=>setPinned(pinned?.id===latest.id?null:latest)}><code>{latest.command}</code><CommandStatus record={latest}/></button>}
    {pinned && <section className="git-command-popover" aria-label="Command output">
      <header><code>{pinned.command}</code><CommandStatus record={pinned}/></header><GitOutput record={pinned} key={pinned.id}/>
    </section>}
    {open && <GitDialog title="Git Command History" size="wide" onClose={()=>setOpen(false)}>
      <div className="git-history-list" data-panel-scroll>
        {error && <p className="git-error" role="alert">{error} <button onClick={()=>setAttempt(value=>value+1)}>Retry</button></p>}
        {!error && !records.length && <p className="git-empty">No commands yet</p>}
        {records.map(record=><CommandRow key={record.id} record={record}/>)}
      </div>
    </GitDialog>}
  </footer>;
}
