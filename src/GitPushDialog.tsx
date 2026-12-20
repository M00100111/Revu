import {useEffect,useRef,useState} from 'react';
import type {GitBranches,GitLocalBranch} from '../shared/gitBranches';
import type {NotificationAction} from './NotificationCenter';
import {formatGitCommand} from '../shared/gitPage';
import {pushArguments,type GitPushRequest,type GitPushResult} from '../shared/gitPush';
import GitDialog,{gitErrorText} from './GitDialog';
import {useGitExecution} from './GitExecutionDialog';
import Icon from './Icon';
import './GitPushDialog.css';

interface PushRow extends GitPushRequest {
  chooseDestination:boolean;
  selected:boolean;
  tip:string|null;
  ahead:number|null;
  behind:number|null;
  error?:string;
}

function initialRow(branch:GitLocalBranch,branches:GitBranches):PushRow {
  const selected=branch.name===branches.current;
  const upstream=branch.upstream?.remote==='.'?null:branch.upstream;
  const defaultRemote=branches.remotes.find(remote=>remote.name==='origin')??branches.remotes[0];
  return {local:branch.name,selected,remote:upstream?.remote??defaultRemote?.name??'',
    target:upstream?.branch??(selected?branch.name:''),chooseDestination:!upstream,setUpstream:!branch.upstream,tip:upstream?.sha??null,
    ahead:upstream?branch.ahead:null,behind:upstream?branch.behind:null,force:false,expectedSha:null};
}

function refreshRow(current:PushRow|undefined,branch:GitLocalBranch,branches:GitBranches):PushRow {
  const next=initialRow(branch,branches);
  if(!current)return next;
  if(current.chooseDestination!==next.chooseDestination || current.setUpstream!==next.setUpstream ||
    !next.chooseDestination&&(next.remote!==current.remote || next.target!==current.target))
    return {...next,selected:current.selected,error:current.error,target:next.chooseDestination&&current.selected?branch.name:next.target};
  if(current.chooseDestination && current.remote && !branches.remotes.some(remote=>remote.name===current.remote))
    return {...current,remote:'',error:'The selected remote no longer exists.'};
  // A failed lease shows the checked push destination, which can differ from
  // the fetch URL. Keep those counts until the user has reviewed the row.
  return current.force&&current.error?current:{...current,tip:next.tip,ahead:next.ahead,behind:next.behind};
}

function afterPush(row:PushRow,result:GitPushResult):PushRow {
  if(!result.error)return {...row,selected:false,force:false,expectedSha:null,error:undefined};
  const state=result.remoteState;
  return {...row,selected:true,error:result.error,
    ...(state?{tip:state.sha,expectedSha:state.sha??row.expectedSha,ahead:state.ahead,behind:state.behind}:{})};
}

export function RowSwitch({label,on,disabled,onClick,title=label,ariaLabel=label}:{label:string;on:boolean;disabled:boolean;title?:string;ariaLabel?:string;onClick:()=>void}){
  return <button type="button" className="model-setting-switch git-push-switch" role="switch" aria-label={ariaLabel}
    aria-checked={on} title={title} disabled={disabled} onClick={onClick}>
    <span className="git-push-off" aria-hidden="true">{label}</span><span>{label}</span>
  </button>;
}

export default function GitPushDialog({projectId,branches,branchError,onClose,onChanged,onSettings,notify}:{
  onSettings:()=>void;
  projectId:string;branches:GitBranches|undefined;branchError:string;onClose:()=>void;onChanged:()=>void;
  notify:(level:'info'|'warning',message:string,action?:NotificationAction)=>void;
}){
  const [rows,setRows]=useState<PushRow[]>([]);
  const remotes=branches?.remotes.map(remote=>remote.name)??[];
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const inFlight=useRef(false);
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const {start,visibleId}=useGitExecution();
  const [executionId,setExecutionId]=useState<string>();
  useEffect(()=>{
    if(!branches)return;
    setRows(old=>{
      const previous=new Map(old.map(row=>[row.local,row]));
      return branches.local.map(branch=>refreshRow(previous.get(branch.name),branch,branches));
    });
  },[branches]);

  function update(local:string,change:Partial<PushRow>){
    setRows(old=>old.map(row=>row.local===local?{...row,error:undefined,...change}:row));
  }
  const requests=rows.filter(row=>row.selected).map(({local,remote,target,setUpstream,force,expectedSha})=>
    ({local,remote,target:target||local,setUpstream,force,expectedSha}));
  const canExecute=!busy&&requests.length>0&&requests.every(row=>row.remote);
  const commands=requests.map(row=>({item:row.local,command:formatGitCommand(pushArguments(row))}));
  async function execute(){
    if(!canExecute||inFlight.current)return;
    inFlight.current=true;setBusy(true);setError('');
    const execution=start('Push',commands,onClose);
    const startedAt=Date.now();
    setExecutionId(execution.id);
    try{
      const results=await window.revu.git.pushBranches(projectId,requests,execution.id);
      execution.finish(results.map(row=>({item:row.local,status:row.error?'Failed':'Succeeded',error:row.error})));
      const byBranch=new Map(results.map(result=>[result.local,result]));
      const succeeded=results.every(row=>!row.error);
      const open=execution.projectIsOpen();
      // The Code panel can be open even when the Git panel has already closed.
      const targets=requests.flatMap(({local,remote,target})=>{
        const result=byBranch.get(local);
        const sha=branches?.local.find(branch=>branch.name===local)?.sha;
        return result&&!result.error&&sha?[{remote,name:target,sha}]:[];
      });
      const suggestion=targets.length
        ?window.revu.github.afterPush(projectId,targets,open&&succeeded?startedAt:undefined).catch(()=>undefined)
        :Promise.resolve(undefined);
      if(!open)return;
      onChanged();
      if(succeeded){
        notify('info','Push succeeded.',{type:'compare-pull-request',suggestion});
        if(mounted.current)onClose();
        return;
      }
      notify('warning','Some branches could not be pushed.');
      if(!mounted.current)return;
      setRows(old=>old.map(row=>{
        const result=byBranch.get(row.local);
        return result?afterPush(row,result):row;
      }));
    }catch(error){
      const outcomes=execution.fail(error);
      if(!execution.projectIsOpen())return;
      const message=gitErrorText(error);
      setError(message);notify('warning',message);onChanged();
      const pushed=new Set(outcomes.filter(row=>row.status==='Succeeded').map(row=>row.item));
      if(mounted.current && pushed.size){
        if(pushed.size===requests.length)onClose();
        else setRows(old=>old.map(row=>pushed.has(row.local)?afterPush(row,{local:row.local}):row));
      }
    }finally{inFlight.current=false;setBusy(false);}
  }
  if(busy || (executionId && visibleId===executionId))return null;
  if(branches && !branchError && !remotes.length) return <GitDialog title="Push" size="push" onClose={onClose}>
    <div className="git-push-no-remotes"><button type="button" onClick={onSettings}>Add a remote in Git Settings to push.</button></div>
  </GitDialog>;
  return <GitDialog title="Push" size="push" onClose={onClose} busy={busy}>
    <div className="git-push-list" data-panel-scroll>
      {(error||branchError)&&<p className="git-error" role="alert">{error||branchError}</p>}
      {!branches&&!branchError&&<p className="git-empty">Loading branches…</p>}
      {branches&&!rows.length&&<p className="git-empty">No local branches to push.</p>}
      {rows.map(row=><section className="git-push-row" data-push-branch={row.local} key={row.local}>
        <div className="git-push-command" data-failed={!!row.error} aria-label="Command preview"
          title={formatGitCommand(pushArguments({...row,remote:row.remote||'<remote>',target:row.target||row.local}))}>
          {row.chooseDestination?<><code>{row.setUpstream?'git push -u':'git push'}</code>
            <select aria-label="Remote" value={row.remote} disabled={busy||!remotes.length} onChange={e=>update(row.local,{remote:e.target.value})}>
              {!row.remote&&<option value="">Remote</option>}
              {remotes.map(remote=><option key={remote} value={remote}>{remote}</option>)}</select>
            <code>{row.local}:</code>
            <input aria-label="Remote branch" disabled={busy} value={row.target}
              onChange={e=>update(row.local,{target:e.target.value})}
              onBlur={()=>{if(row.selected&&!row.target)update(row.local,{target:row.local});}}/></>
            :<code>{formatGitCommand(pushArguments(row,'short'))}</code>}
        </div>
        <span className="git-push-count" title="Pending Pull"><Icon name="gitPullNum" size={12}/>{row.behind??'-'}</span>
        <span className="git-push-count" title="Pending Push"><Icon name="gitPushNum" size={12}/>{row.ahead??'-'}</span>
        <RowSwitch label="Push" on={row.selected} disabled={busy} onClick={()=>update(row.local,{
          selected:!row.selected,target:!row.selected&&!row.target?row.local:row.target,force:false,expectedSha:null
        })}/>
        {!row.chooseDestination&&<RowSwitch label="Force" on={row.force} disabled={busy||!row.selected||!row.force&&!row.tip}
          title={!row.force&&!row.tip?'Fetch the remote branch before enabling Force.':'Force'}
          onClick={()=>update(row.local,{force:!row.force,expectedSha:row.force?null:row.tip})}/>}
        {row.error&&<p className="git-push-error" role="alert">{row.error}</p>}
      </section>)}
    </div>
    <footer><button type="button" className="agent-primary" disabled={!canExecute}
      title={canExecute?commands.map(item=>item.command).join('\n'):undefined} onClick={()=>void execute()}>
      {busy?'Pushing':'Execute'}</button></footer>
  </GitDialog>;
}
