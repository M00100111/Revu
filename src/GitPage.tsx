import {useCallback, useEffect, useState} from 'react';
import type {Project} from '../shared/types';
import type {GitBranches as BranchSnapshot} from '../shared/gitBranches';
import type {GitIntegrationDialogAction,GitIntegrationResult} from '../shared/gitIntegration';
import type {GitCommitFilePreview} from '../shared/gitCommitPreview';
import GitIntegrationDialog from './GitIntegrationDialog';
import GitCommandHistory from './GitCommandHistory';
import GitBranches from './GitBranches';
import GitPushDialog from './GitPushDialog';
import {gitErrorText} from './GitDialog';
import GitRepositorySettings from './GitRepositorySettings';
import GitStatus from './GitStatus';
import GitHistory from './GitHistory';
import {useGitRefresh} from './useGitRefresh';
import {useGitPreferences} from './gitPreferences';
import Icon from './Icon';
import {PanelPortal} from './PanelPortal';
import ProjectDropdown from './ProjectDropdown';
import ResizeHandle from './ResizeHandle';
import './GitPage.css';

type Notice=(level:'info'|'warning'|'error',message:string)=>void;
interface GitPageProps {
  projects:Project[];
  projectId:string|null;
  onProjectChange:(id:string)=>void;
  width:number;
  onResize:(width:number)=>void;
  detailWidth:number;
  onDetailResize:(width:number)=>void;
  detachedWindow?:Window|null;
  onToggleWindow:()=>void;
  notify:Notice;
  onWorkingFile:(project:Project,root:string,path:string,review:boolean)=>void;
  onStagedPreview:(project:Project,root:string,path:string)=>void;
  onCommitPreview:(project:Project,root:string,file:GitCommitFilePreview)=>void;
  hasUnsavedFile:(root:string,path:string)=>boolean;
}
const fetchInterval=5*60*1000;

function useFetch(projectId:string|null,root:string|null,enabled:boolean,notify:Notice) {
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    if(!projectId || !root || !enabled)return;
    const id=projectId;
    let active=true;
    let timer:number;
    function schedule(delay:number) {
      window.clearTimeout(timer);
      timer=window.setTimeout(refresh,delay);
    }
    async function refresh() {
      try {
        const result=await window.revu.git.fetch(id,'auto');
        if(!active)return;
        if(result.status==='Failed' && result.source==='auto')notify('error',result.output.trim() || 'Fetch failed.');
        schedule(Math.max(0,(result.finishedAt??Date.now())+fetchInterval-Date.now()));
      } catch(error) {
        if(active){notify('error',gitErrorText(error));schedule(fetchInterval);}
      }
    }
    // A successful manual Fetch also starts a fresh five-minute interval.
    const unsubscribe=window.revu.git.onCommand(record=>{
      if(record.root===root && record.command==='git fetch --all' && record.status==='Succeeded') {
        schedule(Math.max(0,(record.finishedAt??Date.now())+fetchInterval-Date.now()));
      }
    });
    schedule(0);
    return ()=>{active=false;window.clearTimeout(timer);unsubscribe();};
  },[projectId,root,enabled,notify]);
  const fetchNow=async()=>{
    if(!projectId || !root || busy)return;
    setBusy(true);
    try {
      const result=await window.revu.git.fetch(projectId,'manual');
      if(result.status==='Succeeded')notify('info','Fetch completed.');
      else notify('error',result.output.trim() || 'Fetch failed.');
    } catch(error) {notify('error',gitErrorText(error));}
    finally {setBusy(false);}
  };
  return {busy,fetchNow};
}

function GitPanes({projects,projectId,onProjectChange,width,onResize,detailWidth,onDetailResize,detachedWindow,onToggleWindow,notify,onWorkingFile,onStagedPreview,onCommitPreview,hasUnsavedFile}:GitPageProps) {
  const {autoFetch,commandHistoryLimit}=useGitPreferences();
  const [location,setLocation]=useState<{root:string|null}>();
  const [attempt,setAttempt]=useState(0);
  const [error,setError]=useState('');
  const [initializing,setInitializing]=useState(false);
  const [settings,setSettings]=useState(false);
  const [pushOpen,setPushOpen]=useState(false);
  const [integration,setIntegration]=useState<GitIntegrationDialogAction|null>(null);
  const [headerActions,setHeaderActions]=useState<HTMLSpanElement|null>(null);
  const [branches,setBranches]=useState<BranchSnapshot>();
  const [branchError,setBranchError]=useState('');
  const [tab,setTab]=useState<'Status'|'History'>('Status');
  const [windowWidth,setWindowWidth]=useState<number>();
  const root=location?.root??null;
  const [committedSha,setCommittedSha]=useState<string|null>(null);
  const {revision,refresh}=useGitRefresh(root?projectId:null,detachedWindow??window);
  function integrationFinished(result:GitIntegrationResult){
    refresh();
    if(result.view==='History')setCommittedSha(result.head);
    if(result.view!=='keep')setTab(result.view);
  }
  useEffect(()=>{
    if(!projectId||!root)return;
    let active=true;
    void window.revu.git.branches(projectId).then(snapshot=>{
      if(active){setBranches(snapshot);setBranchError('');}
    }).catch(error=>{if(active)setBranchError(gitErrorText(error));});
    return ()=>{active=false;};
  },[projectId,root,revision]);
  useEffect(()=>{
    if(!projectId||!root)return;
    void window.revu.git.watchGitWorktree(projectId).catch(error=>notify('error',gitErrorText(error)));
    return ()=>{void window.revu.git.watchGitWorktree(null).catch(error=>notify('error',gitErrorText(error)));};
  },[projectId,root,notify]);
  const {busy,fetchNow}=useFetch(projectId,root,autoFetch,notify);
  const retry=useCallback(()=>setAttempt(count=>count+1),[]);
  useEffect(()=>{
    if(!projectId)return;
    let active=true;
    setError('');
    void window.revu.git.inspect(projectId).then(repository=>{if(active)setLocation(repository);})
      .catch(error=>{if(active)setError(gitErrorText(error));});
    return ()=>{active=false;};
  },[projectId,attempt]);

  async function initialize() {
    if(!projectId || initializing)return;
    setInitializing(true);setError('');
    try {setLocation(await window.revu.git.initialize(projectId));}
    catch(error){setError(gitErrorText(error));}
    finally {setInitializing(false);}
  }
  const activeProject=projects.find(project=>project.id===projectId);
  return <>
    <aside className={'explorer git-page'+(detachedWindow?' detached':'')} aria-label="Git"
      style={{width:detachedWindow?(projectId?(windowWidth??'50%'):'100%'):width}}>
      <header className="explorer-header"><span>Git</span><div className="review-header-actions">
        {root && <button className="icon-button" title="Git Settings" aria-label="Git Settings" onClick={()=>setSettings(true)}>
          <Icon name="sessionSettings" size={17}/>
        </button>}
        {!detachedWindow && <button className="icon-button" title="Separate Git window" aria-label="Separate Git window" onClick={onToggleWindow}>
          <Icon name="panelSeparate" size={17}/>
        </button>}
      </div></header>
      {activeProject && <div className="git-toolbar">
        <ProjectDropdown projects={projects} value={activeProject.id} onChange={onProjectChange} allowAll={false} label="Git project"/>
        {root && <>
          <button className="icon-button git-fetch" aria-label="Fetch" title="git fetch --all" disabled={busy} onClick={()=>void fetchNow()}>
            <Icon name="gitFetch" size={16}/>
          </button>
          <button className="icon-button" aria-label="Pull" title="git pull" disabled={branches?.current===null} onClick={()=>setIntegration({type:'pull'})}>
            <Icon name="gitPull" size={16}/>
          </button>
          <button className="icon-button" aria-label="Push" title="git push" onClick={()=>setPushOpen(true)}>
            <Icon name="gitPush" size={16}/>
          </button>
          <div className="model-setting-switch git-view-switch" role="group" aria-label="Git view">
            {(['Status','History'] as const).map(view=><button key={view} aria-pressed={view===tab} className={view===tab?'active':''}
              onClick={()=>setTab(view)}>{view}</button>)}
          </div>
        </>}
      </div>}
      {!activeProject && <p className="sidebar-empty">Open a project to begin</p>}
      {root && projectId && <>
        {branchError && <p className="git-error" role="alert">{branchError} <button onClick={refresh}>Retry</button></p>}
        {branches && <GitBranches projectId={projectId} branches={branches} onChanged={refresh}
          onSwitched={()=>setTab('Status')} onPush={()=>setPushOpen(true)} onIntegration={setIntegration} notify={notify}/>}
      </>}
      {root && projectId && <GitCommandHistory projectId={projectId} root={root} limit={commandHistoryLimit}/>}
      {detachedWindow ? projectId && <ResizeHandle onResize={setWindowWidth} label="Resize Git panes"/>
        : <ResizeHandle width={width} onResize={onResize}/>}
    </aside>
    {activeProject && <section className="review-chunk-pane git-detail" aria-label={root?tab:'Repository'}
      style={detachedWindow?undefined:{width:detailWidth}}>
      <header className="explorer-header"><span>{root?tab:''}</span><span ref={setHeaderActions} className="review-header-actions"/></header>
      {root && projectId && <>
        <div className="git-status-view" hidden={tab!=='Status'}>
          <GitStatus projectId={projectId} root={root} active={tab==='Status'} refreshKey={revision} onChanged={refresh}
            headerActions={headerActions} hasUnsavedFile={path=>hasUnsavedFile(root,path)} onIntegrationResult={integrationFinished}
            onOpenFile={path=>onWorkingFile(activeProject,root,path,false)}
            onReviewFile={path=>onWorkingFile(activeProject,root,path,true)}
            onOpenPreview={path=>onStagedPreview(activeProject,root,path)}
            onCommitted={sha=>{setCommittedSha(sha);setTab('History');}}
            onSettings={()=>setSettings(true)} notify={notify}/>
        </div>
        {tab==='History'&&<GitHistory projectId={projectId} selectedSha={committedSha} refreshKey={revision}
          branches={branches} onSelect={setCommittedSha} onResult={integrationFinished} onIntegration={setIntegration}
          onOpenPreview={file=>onCommitPreview(activeProject,root,file)} notify={notify}/>}
      </>}
      {!location && !error && <p className="sidebar-empty">Checking repository…</p>}
      {location?.root===null && <div className="git-initialize">
        <Icon name="gitLogo" size={126} style={{height:54}}/>
        <p>Initialize a Git repository in this folder?</p>
        <button className="agent-primary" title="git init ." disabled={initializing} onClick={()=>void initialize()}>{initializing?'Initializing':'git init .'}</button>
      </div>}
      {error && <div className="git-inspect-error" role="alert"><p>{error}</p>
        {!location && <button onClick={retry}>Retry</button>}
      </div>}
      {!detachedWindow && <ResizeHandle width={detailWidth} onResize={onDetailResize} label="Resize Git detail pane"/>}
    </section>}
    {settings && projectId && <GitRepositorySettings projectId={projectId} onClose={()=>{setSettings(false);refresh();}}/>}
    {pushOpen && root && projectId && <GitPushDialog projectId={projectId} branches={branches} branchError={branchError} notify={notify}
      onClose={()=>setPushOpen(false)} onChanged={refresh}/>}
    {integration && root && projectId && <GitIntegrationDialog projectId={projectId} initial={integration}
      onClose={()=>setIntegration(null)} onResult={integrationFinished} notify={notify}/>}
  </>;
}

export default function GitPage(props:GitPageProps) {
  return <PanelPortal targetWindow={props.detachedWindow}><GitPanes key={props.projectId} {...props}/></PanelPortal>;
}
