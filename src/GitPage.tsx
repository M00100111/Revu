import {useCallback, useEffect, useRef, useState, type MouseEvent} from 'react';
import type {Project} from '../shared/types';
import type {GitBranches as BranchSnapshot} from '../shared/gitBranches';
import type {GitWorktreeSource} from '../shared/gitWorktreeCreate';
import type {GitIntegrationDialogAction,GitIntegrationResult} from '../shared/gitIntegration';
import type {GitStashPreview} from '../shared/gitStash';
import type {GitCommitFilePreview} from '../shared/gitCommitPreview';
import GitIntegrationDialog from './GitIntegrationDialog';
import GitCommandHistory from './GitCommandHistory';
import {GitExecutionProvider, useGitExecution} from './GitExecutionDialog';
import GitBranches from './GitBranches';
import GitPushDialog from './GitPushDialog';
import GitWorktrees from './GitWorktrees';
import GitWorktreeCreateDialog from './GitWorktreeCreateDialog';
import type {WorktreeProjectChanges} from '../shared/gitPage';
import {gitErrorText} from './GitDialog';
import GitRepositorySettings from './GitRepositorySettings';
import GitStatus from './GitStatus';
import GitHistory from './GitHistory';
import {signalGitIndexChange,useGitRefresh} from './useGitRefresh';
import {onlyGitView,setGitPreference,useGitPreferences,type GitView,type GitPanesVisible} from './gitPreferences';
import Icon from './Icon';
import {PanelPortal} from './PanelPortal';
import ProjectDropdown from './ProjectDropdown';
import ResizeHandle from './ResizeHandle';
import ScrollbarScope from './ScrollbarScope';
import './GitPage.css';
import type {NotificationAction} from './NotificationCenter';

type Notice=(level:'info'|'warning'|'error',message:string,action?:NotificationAction)=>void;
interface GitPageProps {
  projects:Project[];
  projectId:string|null;
  onProjectChange:(target:string|Project)=>void;
  width:number;
  onResize:(width:number)=>void;
  detailWidths:Record<GitView,number>;
  onDetailResize:(view:GitView,width:number)=>void;
  detachedWindow?:Window|null;
  onToggleWindow:()=>void;
  notify:Notice;
  onWorkingFile:(project:Project,root:string,path:string,review:boolean)=>void;
  onStagedPreview:(project:Project,root:string,path:string)=>void;
  onSnapshotPreview:(project:Project,root:string,file:GitCommitFilePreview|GitStashPreview)=>void;
  hasUnsavedFile:(root:string,path:string)=>boolean;
  onOpenWorktree:(project:Project)=>void;
  onWorktreeProjects:(result:WorktreeProjectChanges)=>void;
}
const fetchInterval=5*60*1000;

function useFetch(projectId:string|null,root:string|null,enabled:boolean,notify:Notice) {
  const [busy,setBusy]=useState(false);
  const {start}=useGitExecution();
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
    const execution=start('Fetch','git fetch --all');
    try {
      const result=await window.revu.git.fetch(projectId,'manual',execution.id);
      execution.finish([{status:result.status==='Succeeded'?'Succeeded':'Failed',record:result}]);
      if(result.status==='Succeeded')notify('info','Fetch completed.');
      else notify('error',result.output.trim() || 'Fetch failed.');
    } catch(error) {execution.fail(error);notify('error',gitErrorText(error));}
    finally {setBusy(false);}
  };
  return {busy,fetchNow};
}

function GitPanes({projects,projectId,onProjectChange,width,onResize,detailWidths,onDetailResize,detachedWindow,onToggleWindow,notify,onWorkingFile,onStagedPreview,onSnapshotPreview,hasUnsavedFile,onOpenWorktree,onManageWorktrees}:GitPageProps & {onManageWorktrees:(id:string)=>void}) {
  const {autoFetch,commandHistoryLimit,detail}=useGitPreferences();
  const [location,setLocation]=useState<{root:string|null}>();
  const [attempt,setAttempt]=useState(0);
  const [error,setError]=useState('');
  const [initializing,setInitializing]=useState(false);
  const [settings,setSettings]=useState(false);
  const [pushOpen,setPushOpen]=useState(false);
  const [integration,setIntegration]=useState<GitIntegrationDialogAction|null>(null);
  const [headerActions,setHeaderActions]=useState<HTMLSpanElement|null>(null);
  const [branches,setBranches]=useState<BranchSnapshot>();
  const [worktreeSource,setWorktreeSource]=useState<GitWorktreeSource|null>(null);
  const [branchError,setBranchError]=useState('');
  const paneStrip=useRef<HTMLDivElement>(null);
  const firstClick=useRef<{view:GitView;before:GitPanesVisible;button:HTMLButtonElement}|null>(null);
  const singleClickTimer=useRef<number|undefined>(undefined);
  useEffect(()=>()=>window.clearTimeout(singleClickTimer.current),[]);
  function openTab(view:GitView) {
    setGitPreference('detail',current=>current[view]?current:onlyGitView(view));
    (detachedWindow??window).requestAnimationFrame(()=>{
      paneStrip.current?.querySelector(`.git-detail[aria-label="${view}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
  }
  function hideTab(view:GitView) {
    setGitPreference('detail',current=>({...current,[view]:false}));
  }
  function selectView(event:MouseEvent<HTMLButtonElement>,view:GitView) {
    if(event.detail>1)return;
    window.clearTimeout(singleClickTimer.current);
    if(event.detail===0) {
      firstClick.current=null;
      setGitPreference('detail',onlyGitView(view));
      return;
    }
    // Keep the button in place between clicks, including in a narrow detached window.
    singleClickTimer.current=window.setTimeout(()=>setGitPreference('detail',onlyGitView(view)),400);
    firstClick.current={view,before:detail,button:event.currentTarget};
  }
  function toggleClickedView() {
    const first=firstClick.current;
    if(!first)return;
    window.clearTimeout(singleClickTimer.current);
    setGitPreference('detail',{...first.before,[first.view]:!first.before[first.view]});
  }
  function guardMovedButton(event:MouseEvent<HTMLDivElement>) {
    if(event.type==='mousedown' && event.detail===1)firstClick.current=null;
    const first=firstClick.current;
    if(event.detail!==2 || !first || first.button.contains(event.target as Node))return;
    // A longer native double-click interval can outlast the deferred single click.
    event.preventDefault();
    event.stopPropagation();
    if(event.type==='click')toggleClickedView();
  }
  const root=location?.root??null;
  const [committedSha,setCommittedSha]=useState<string|null>(null);
  const {revision,refresh}=useGitRefresh(root?projectId:null,detachedWindow??window);
  function integrationFinished(result:GitIntegrationResult){
    refresh();
    if(result.view==='History')setCommittedSha(result.head);
    if(result.view!=='keep')openTab(result.view);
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
    try {
      setLocation(await window.revu.git.initialize(projectId));
      openTab('Status');
    }
    catch(error){setError(gitErrorText(error));}
    finally {setInitializing(false);}
  }
  const activeProject=projects.find(project=>project.id===projectId);
  const views=['Status','History'] as const;
  const visibleViews=activeProject&&root?views.filter(view=>detail[view]):[];
  const totalDetailWidth=visibleViews.reduce((sum,view)=>sum+detailWidths[view],0);
  return <>
    <div ref={paneStrip} className="git-panes" data-panel-scroll style={{width:detachedWindow?'100%':width+totalDetailWidth}}
      onMouseDownCapture={guardMovedButton} onClickCapture={guardMovedButton} onDoubleClickCapture={guardMovedButton}>
    <aside className={'explorer git-page'+(visibleViews.length?' has-detail':'')} aria-label="Git"
      style={{width:detachedWindow?`calc(100% - ${totalDetailWidth}px)`:width}}>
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
          <div className="git-view-controls">
            <button className="icon-button" aria-label="Worktree" title="git worktree" onClick={()=>onManageWorktrees(activeProject.id)}>
              <Icon name="gitWorktree" size={16}/>
            </button>
            <div className="model-setting-switch git-view-switch" role="group" aria-label="Git view">
              {views.map(view=><button key={view} aria-pressed={detail[view]} aria-expanded={detail[view]}
                className={detail[view]?'active':''} onClick={event=>selectView(event,view)}
                onDoubleClick={toggleClickedView}>{view}</button>)}
            </div>
          </div>
        </>}
      </div>}
      {!activeProject && <p className="sidebar-empty">Open a project to begin</p>}
      {activeProject && !location && !error && <p className="sidebar-empty">Checking repository…</p>}
      {activeProject && location?.root===null && <div className="git-initialize">
        <Icon name="gitLogo" size={105} style={{height:45}}/>
        <p>Initialize a Git repository in this folder?</p>
        <button className="agent-primary" title="git init ." disabled={initializing} onClick={()=>void initialize()}>{initializing?'Initializing':'git init .'}</button>
      </div>}
      {activeProject && error && <div className="git-inspect-error" role="alert"><p>{error}</p>
        {!location && <button onClick={retry}>Retry</button>}
      </div>}
      {root && projectId && <>
        {branchError && <p className="git-error" role="alert">{branchError} <button onClick={refresh}>Retry</button></p>}
        {branches && <GitBranches projectId={projectId} branches={branches} onChanged={refresh}
          onWorktree={setWorktreeSource} onOpenWorktree={onOpenWorktree} onProjectChange={onProjectChange}
          onSwitched={()=>openTab('Status')} onPush={()=>setPushOpen(true)} onIntegration={setIntegration} notify={notify}/>}
      </>}
      {root && projectId && <GitCommandHistory key={root} projectId={projectId} root={root} limit={commandHistoryLimit}/>}
      {!detachedWindow && <ResizeHandle onResize={onResize}/>}
    </aside>
    {activeProject && root && projectId && views.map(view=><section key={view} className="review-chunk-pane git-detail" aria-label={detail[view]?view:undefined}
      hidden={!detail[view]} style={{width:detailWidths[view]}}>
      <header className="explorer-header"><span>{view}</span><div className="review-header-actions">
        {view==='Status' && <span ref={setHeaderActions} className="review-header-actions"/>}
        <button type="button" className="icon-button" title="Hide" aria-label={'Hide '+view} onClick={()=>hideTab(view)}>
          <Icon name="gitHide" size={14}/>
        </button>
      </div></header>
      {view==='Status' ? <div className="git-status-view">
        <GitStatus projectId={projectId} root={root} active={detail.Status} refreshKey={revision} onChanged={refresh}
          headerActions={headerActions} hasUnsavedFile={path=>hasUnsavedFile(root,path)} onIntegrationResult={integrationFinished}
          onOpenFile={path=>onWorkingFile(activeProject,root,path,false)}
          onReviewFile={path=>onWorkingFile(activeProject,root,path,true)}
          onStashPreview={file=>onSnapshotPreview(activeProject,root,file)}
          onOpenPreview={path=>onStagedPreview(activeProject,root,path)}
          onCommitted={sha=>{setCommittedSha(sha);openTab('History');}}
          onSettings={()=>setSettings(true)} notify={notify}/>
      </div> : detail.History && <GitHistory projectId={projectId} root={root} selectedSha={committedSha} refreshKey={revision}
        branches={branches} onSelect={setCommittedSha} onWorktree={setWorktreeSource} onResult={integrationFinished} onIntegration={setIntegration}
        onOpenPreview={file=>onSnapshotPreview(activeProject,root,file)} notify={notify}/>}
      <ResizeHandle edge={detachedWindow?'left':'right'} onResize={next=>onDetailResize(view,next)} label={'Resize Git '+view}/>
    </section>)}
    </div>
    {worktreeSource && projectId && root && <GitWorktreeCreateDialog
      projectId={projectId} root={root} source={worktreeSource} branches={branches} onClose={()=>setWorktreeSource(null)}
      onCreated={result=>{
        setWorktreeSource(null);
        refresh();
        if(result.project)onOpenWorktree(result.project);
        if(result.openError)notify('warning','Worktree created at '+result.path+'. File: '+result.openError);
      }}/>}
    {settings && projectId && <GitRepositorySettings projectId={projectId} onClose={()=>{setSettings(false);refresh();}}/>}
    {pushOpen && root && projectId && <GitPushDialog projectId={projectId} branches={branches} branchError={branchError} notify={notify}
      onClose={()=>setPushOpen(false)} onSettings={()=>{setPushOpen(false);setSettings(true);}} onChanged={refresh}/>}
    {integration && root && projectId && <GitIntegrationDialog projectId={projectId} initial={integration}
      onClose={()=>setIntegration(null)} onResult={integrationFinished} notify={notify}/>}
  </>;
}

export default function GitPage(props:GitPageProps) {
  const [source,setSource]=useState<string|null>(null);
  const [manager,setManager]=useState<string|null>(null);
  const {notify}=props;
  useEffect(()=>{
    if(!source)return;
    let active=true;
    let opened:string|undefined;
    const release=(id:string)=>{void window.revu.git.endWorktreeManager(id).catch(error=>notify('error',gitErrorText(error)));};
    void window.revu.git.beginWorktreeManager(source).then(id=>{
      if(!active){release(id);return;}
      opened=id;setManager(id);
    }).catch(error=>{if(active){notify('error',gitErrorText(error));setSource(null);}});
    return ()=>{active=false;if(opened)release(opened);};
  },[source,notify]);
  return <PanelPortal targetWindow={props.detachedWindow}><ScrollbarScope>
    <GitExecutionProvider key={props.projectId}><GitPanes {...props} onManageWorktrees={setSource}/></GitExecutionProvider>
    {manager && <GitWorktrees projectId={manager} currentProjectId={props.projectId} projects={props.projects} notify={notify}
      onClose={()=>{setManager(null);setSource(null);}}
      onOpen={async path=>props.onOpenWorktree(await window.revu.git.openWorktree(manager,path))}
      onAction={async action=>{
        const result=await window.revu.git.worktreeAction(manager,action);
        props.onWorktreeProjects(result);
        if(result.error)throw new Error(result.error);
      }}
      onChanged={()=>{if(props.projectId)signalGitIndexChange(props.projectId);}}/>}
  </ScrollbarScope></PanelPortal>;
}
