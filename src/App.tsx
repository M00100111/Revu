import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {locateCitation,projectRelativePath,type CiteRequest,type CiteTarget,type DiffSnapshot} from '../shared/citations';
import { fileMenuTargets, updateFileTabs } from './editorTabs';
import { defineRevuThemes, monaco, tokenizeSnapshot, type OpenFile, type Project } from './editor';
import { api, errorMessage } from './files';
import type { Entry, Snapshot } from '../shared/types';
import {stashPreviewLabels,type GitStashPreview} from '../shared/gitStash';
import {commitPreviewLabels,type GitCommitFilePreview} from '../shared/gitCommitPreview';
import { useWorkspace } from './useWorkspace';
import EditorArea, {type ReviewRevealMode} from './EditorArea';
import FileSidebar from './FileSidebar';
import {moveFileSidebarItem,reconcileFileSidebarOrder} from './fileSidebarOrder';

import Icon from './Icon';
import Sidebar, { type Panel } from './Sidebar';
import ScrollbarScope from './ScrollbarScope';
import TabBar, { type EditorTabItem, type TabContextAction } from './TabBar';
import ReviewDashboard from './ReviewDashboard';
import GitPage from './GitPage';
import GitHubPage from './GitHubPage';
import {clearPullSessions} from './githubPullSession';
import {GitHubDiffProvider,type DiffReveal} from './GitHubDiffContext';
import GitHubDiffEditor from './GitHubDiffEditor';
import type {GitHubDiffDocument} from './githubDiff';
import type {GitHubFile} from '../shared/github';
import type {WorktreeProjectChanges} from '../shared/gitPage';
import {signalGitIndexChange} from './useGitRefresh';
import {useGitPreferences} from './gitPreferences';
import ReadonlyEditor from './ReadonlyEditor';
import StagedFileEditor,{GitSnapshotEditor} from './StagedFileEditor';
import SettingsPage, { SettingsSidebar, type SettingsCategory } from './SettingsPage';
import WindowControls from './WindowControls';
import SaveAllDialog from './SaveAllDialog';
import PanelWindowControls, {usePanelMaximized} from './PanelWindowControls';
import {usePanelWindows} from './usePanelWindows';
import type {PanelWindow} from '../shared/panelWindows';
import {useChatToolbarSettings} from './ChatToolbarSettings';
import NotificationCenter, { type AppNotification, type NotificationAction, type NotificationLevel } from './NotificationCenter';
import { defaultTabExpansion, type FileTabExpansion, type FileTabOverflow } from './tabLayout';
import AgentChat, { type AgentNavigationRequest, type AgentNotice, type ToolDetailRequest } from './AgentChat';
import {placementsFor,useCodePins} from './useCodePins';
import type {PinTarget} from '../shared/codePins';
import type {PinPlacement} from '../shared/pinLayout';
import {codeLineCount} from '../shared/codeSource';

type GitSnapshot=GitCommitFilePreview|GitStashPreview;
const snapshotLabels=(file:GitSnapshot)=>'entry' in file?stashPreviewLabels(file):commitPreviewLabels(file);

interface ToolDocument {
  id:string;projectId:string;sessionId?:string;toolCallId?:string;name:string;model:monaco.editor.ITextModel;
  snapshotFile?:OpenFile;
  stagedPath?:string;
  gitSnapshot?:GitSnapshot;
  github?:Omit<GitHubFile,'text'>;
  prDiff?:GitHubDiffDocument;
  preview?:boolean;
}
type AppEditorTab=(EditorTabItem&{kind:'file';file:OpenFile})|(EditorTabItem&{kind:'tool';toolDocument:ToolDocument});

const savedWidth=(key:string,fallback:number)=>{
  const value=Number(localStorage.getItem(key));
  return Number.isFinite(value)&&value>=250?value:fallback;
};
const savedStringSet=(key:string)=>{
  try{
    const value=JSON.parse(localStorage.getItem(key)??'[]');
    return new Set<string>(Array.isArray(value)?value.filter((item:unknown)=>typeof item==='string'):[]);
  }catch{return new Set<string>();}
};
const savedFontSize=()=>{
  const value=Number(localStorage.getItem('revu-editor-font-size'));
  return Number.isFinite(value)&&value>=10&&value<=24?value:14;
};
const savedColor=(key:string,fallback:string)=>{
  const value=localStorage.getItem(key)?.toUpperCase();
  return value&&/^#[0-9A-F]{6}$/.test(value)?value:fallback;
};

const savedSidebarOrder=()=>{
  try{
    const value=JSON.parse(localStorage.getItem('revu-file-sidebar-order')??'[]');
    return Array.isArray(value)?value.filter((item:unknown)=>typeof item==='string'):[];
  }catch{return [];}
};

export default function App(){
  const [dark,setDark]=useState(()=>localStorage.getItem('revu-theme')==='dark');
  const [lightThemeColor,setLightThemeColor]=useState(()=>savedColor('revu-light-theme-color','#FFFFFF'));
  const [darkThemeColor,setDarkThemeColor]=useState(()=>savedColor('revu-dark-theme-color','#191919'));
  const [showThemeSwitcher,setShowThemeSwitcher]=useState(()=>localStorage.getItem('revu-show-theme-switcher')!=='false');
  const [showDockButton,setShowDockButton]=useState(()=>localStorage.getItem('revu-show-dock-button')!=='false');
  const chatToolbar=useChatToolbarSettings();
  const [panel,setPanel]=useState<Panel>('files');
  const {commandHistoryLimit}=useGitPreferences();
  const [gitProjectRoot,setGitProjectRoot]=useState(()=>localStorage.getItem('revu-git-project'));
  const [githubProjectRoot,setGithubProjectRoot]=useState(()=>localStorage.getItem('revu-github-project'));
  const [gitDetailWidths,setGitDetailWidths]=useState(()=>{
    const previous=savedWidth('revu-git-detail-width',320);
    return {Status:savedWidth('revu-git-status-width',previous),History:savedWidth('revu-git-history-width',previous)};
  });
  const [syncWidths,setSyncWidths]=useState(()=>localStorage.getItem('revu-sync-sidebar-widths')!=='false');
  const [widths,setWidths]=useState(()=>({
    shared:savedWidth('revu-sidebar-width',250),
    files:savedWidth('revu-file-sidebar-width',250),
    review:savedWidth('revu-review-sidebar-width',250),
    git:savedWidth('revu-git-sidebar-width',250),
    github:savedWidth('revu-github-sidebar-width',250),
    settings:savedWidth('revu-settings-sidebar-width',250),
  }));
  const [{ids:tabs,previews},dispatchTabs]=useReducer(updateFileTabs,{ids:[],previews:[]});
  const keepTab=useCallback((id:string)=>{
    if(id.startsWith('revu-github:')){
      setToolDocuments(current=>current.map(doc=>doc.id===id?{...doc,preview:false}:doc));
    }else dispatchTabs({type:'keep',id});
  },[]);
  const [previewMode,setPreviewMode]=useState(()=>localStorage.getItem('revu-file-open-mode')==='preview');
  const treeOpens=useRef(Promise.resolve());
  const [toolDocuments,setToolDocuments]=useState<ToolDocument[]>([]);
  const [diffReveal,setDiffReveal]=useState<(DiffReveal&{id:string})>();
  const finishDiffReveal=useCallback(()=>setDiffReveal(undefined),[]);
  const [activeId,setActiveId]=useState<string|null>(null);
  const [previewRevealId,setPreviewRevealId]=useState<string|null>(null);
  const finishPreviewReveal=useCallback(()=>setPreviewRevealId(null),[]);
  useEffect(()=>{
    if(previewRevealId!==null&&previewRevealId!==activeId)setPreviewRevealId(null);
  },[activeId,previewRevealId]);
  const [projectId,setProjectId]=useState<string|null>(null);
  const [otherSelected,setOtherSelected]=useState(false);
  const [mixed,setMixed]=useState(()=>localStorage.getItem('revu-editor-tab-mode')==='mixed');
  const [fileTabOverflow,setFileTabOverflow]=useState<FileTabOverflow>(()=>
    localStorage.getItem('revu-file-tab-overflow')==='wrap'?'wrap':'scroll');
  const [fileTabExpansion,setFileTabExpansion]=useState<FileTabExpansion>(()=>defaultTabExpansion(
    localStorage.getItem('revu-file-tab-overflow')==='wrap'?'wrap':'scroll'));
  const [hideSingleProjectTabs,setHideSingleProjectTabs]=useState(()=>localStorage.getItem('revu-hide-single-project-tabs')==='true');
  const [settingsCategory,setSettingsCategory]=useState<SettingsCategory>('interaction');
  const [fontSize,setFontSize]=useState(savedFontSize);
  const [chatAtTop,setChatAtTop]=useState(()=>localStorage.getItem('revu-chat-placement')==='top');
  const [notifications,setNotifications]=useState<AppNotification[]>([]);
  const [notificationsOpen,setNotificationsOpen]=useState(false);
  const [agentOpen,setAgentOpen]=useState(false);
  const [focusComposerRequest,setFocusComposerRequest]=useState(0);
  const focusBeforeChat=useRef<HTMLElement|null>(null);
  const [agentNavigation,setAgentNavigation]=useState<AgentNavigationRequest|null>(null);
  const [agentWidth,setAgentWidth]=useState(()=>savedWidth('revu-agent-width',400));
  const [picking,setPicking]=useState(false);
  const [reveal,setReveal]=useState<{id:string;line:number;lastLine?:number;href?:string;pinId?:string;diff?:DiffSnapshot}|null>(null);
  const [citeRequest,setCiteRequest]=useState<CiteRequest>();
  const lastRevealedTab=useRef<string|null>(null);
  const [treeTarget,setTreeTarget]=useState<{projectId:string|null;path:string;token:number;fromEditor?:boolean}>();
  const [reviewFilter,setReviewFilter]=useState('all');
  const [reviewSelected,setReviewSelected]=useState('');
  const [reviewReveal,setReviewReveal]=useState<{fileId:string;itemId:string;token:number}|null>(null);
  const [expandedReviewRecords,setExpandedReviewRecords]=useState<Set<string>>(()=>new Set());
  const [reviewSplit,setReviewSplit]=useState(()=>localStorage.getItem('revu-review-split')==='true');
  const [reviewChunkWidth,setReviewChunkWidth]=useState(()=>savedWidth('revu-review-chunk-width',320));
  const [collapsedProjects,setCollapsedProjects]=useState(()=>savedStringSet('revu-collapsed-projects'));
  const [expandedDirectories,setExpandedDirectories]=useState(()=>savedStringSet('revu-expanded-directories'));
  const notify=useCallback((level:NotificationLevel,message:string,action?:NotificationAction)=>{
    const createdAt=Date.now();
    const entry:AppNotification={id:crypto.randomUUID(),level,message,createdAt,read:false,toast:true,count:1};
    if(action?.type==='compare-pull-request'){
      // A push has its own notification while GitHub checks it. Never restart the toast timer.
      setNotifications(current=>[{...entry,compare:null},...current]);
      void action.suggestion.then(compare=>{
        if(!compare)return;
        setNotifications(current=>current.some(item=>item.compare?.key===compare.key)?current:
          current.map(item=>item.id===entry.id?{...item,compare}:item));
      }).catch(()=>{/* A failed lookup does not change the successful push. */});
      return;
    }
    setNotifications(current=>{
      const duplicate=current.find(item=>item.compare===undefined&&item.level===level&&item.message===message&&createdAt-item.createdAt<3000);
      if(duplicate){
        const updated={...duplicate,createdAt,read:false,toast:true,count:duplicate.count+1,action:action??duplicate.action};
        return [updated,...current.filter(item=>item.id!==duplicate.id)];
      }
      return [{...entry,action},...current];
    });
  },[]);
  const [closeToTray,setCloseToTray]=useState<boolean|null>(null);
  const notifyError=useCallback((message:string)=>notify('error',message),[notify]);
  useEffect(()=>{
    void window.revu.git.setHistoryLimit(commandHistoryLimit).catch(error=>notifyError(errorMessage(error)));
  },[commandHistoryLimit,notifyError]);
  useEffect(()=>{
    let live=true;
    void window.revu.closeToTray().then(value=>{if(live)setCloseToTray(value);}).catch(error=>notifyError(errorMessage(error)));
    return ()=>{live=false;};
  },[notifyError]);
  async function changeCloseToTray(value:boolean){
    try{setCloseToTray(await window.revu.closeToTray(value));}
    catch(error){notifyError(errorMessage(error));}
  }
  const onDetach=useCallback((name:PanelWindow)=>{
    if(name==='chat')setAgentOpen(true);
    else setPanel(current=>current===name?null:current);
  },[]);
  const onDock=useCallback((name:PanelWindow)=>{
    if(name==='chat')setAgentOpen(true);else setPanel(name);
  },[]);
  const {windows,isDetached,focus:focusWindow,toggle:toggleWindow,dockAll}=usePanelWindows(onDetach,onDock,notifyError);
  const chatMaximized=usePanelMaximized('chat',windows.chat);
  const reviewMaximized=usePanelMaximized('review',windows.review);
  const reviewVisible=panel==='review'||!!windows.review;
  const gitMaximized=usePanelMaximized('git',windows.git);
  const gitVisible=panel==='git'||!!windows.git;
  const githubMaximized=usePanelMaximized('github',windows.github);
  const showChat=useCallback(()=>{
    setAgentOpen(true);
    focusWindow('chat');
  },[focusWindow]);
  function toggleChat(){
    if(windows.chat){focusWindow('chat');return;}
    const active=document.activeElement;
    if(!agentOpen){
      focusBeforeChat.current=active instanceof HTMLElement&&active!==document.body?active:null;
      setFocusComposerRequest(value=>value+1);
    }else{
      const previous=focusBeforeChat.current;
      focusBeforeChat.current=null;
      if(active instanceof HTMLElement&&(active===document.body||active.closest('.agent-chat'))){
        if(previous?.isConnected)previous.focus({preventScroll:true});
        if(document.activeElement===active)active.blur();
      }
    }
    setAgentOpen(!agentOpen);
  }
  const showReview=()=>{
    if(!isDetached('review'))setPanel('review');
    focusWindow('review');
  };
  const showEditor=useCallback(()=>{
    setPanel(current=>current==='settings'?null:current);
    focusWindow('main');
  },[focusWindow]);
  const cite=useCallback((request:CiteRequest)=>{setCiteRequest(request);showChat();},[showChat]);
  const notifyWarning=useCallback((message:string)=>notify('warning',message),[notify]);
  const dismissToast=useCallback((id:string)=>setNotifications(current=>current.map(item=>
    item.id===id?{...item,toast:false,read:true}:item)),[]);
  const deleteNotification=useCallback((id:string)=>setNotifications(current=>current.filter(item=>item.id!==id)),[]);
  const activateNotification=useCallback((id:string,target?:'compare')=>{
    const notification=notifications.find(item=>item.id===id);
    setNotifications(current=>current.map(item=>item.id===id?{...item,read:true,toast:false}:item));
    if(target==='compare'&&notification?.compare){
      setNotificationsOpen(false);
      void window.revu.openExternal(notification.compare.url).then(opened=>{
        if(!opened)notifyError('Unable to open GitHub.');
      }).catch(()=>notifyError('Unable to open GitHub.'));
      return;
    }
    const action=notification?.action;
    if(action?.type==='open-agent-session'){
      showChat();setNotificationsOpen(false);
      setAgentNavigation(current=>({projectId:action.projectId,sessionId:action.sessionId,
        runKey:action.runKey,token:(current?.token??0)+1}));
    }
  },[notifications,showChat,notifyError]);
  const handleAgentNotice=useCallback((notice:AgentNotice)=>{
    if(notice.question===false){setNotifications(current=>current.map(item=>item.action?.question&&item.action.projectId===notice.projectId&&item.action.sessionId===notice.sessionId
      ?{...item,read:true,toast:false,message:item.message.replace(/^Question ·/,'Question resolved ·'),action:{...item.action,question:false}}:item));return;}
    if(notice.question){
      setNotifications(current=>{
        const existing=current.find(item=>item.action?.question&&item.action.projectId===notice.projectId&&item.action.sessionId===notice.sessionId);
        if(existing)return current.map(item=>item.id===existing.id?{...item,message:notice.message}:item);
        return [{id:crypto.randomUUID(),level:'persistent-info',message:notice.message,createdAt:Date.now(),read:false,toast:true,count:1,action:{type:'open-agent-session',projectId:notice.projectId,sessionId:notice.sessionId,question:true}},...current];
      });return;
    }
    notify(notice.level,notice.message,{type:'open-agent-session',projectId:notice.projectId,sessionId:notice.sessionId,runKey:notice.runKey});
  },[notify]);
  const readAllNotifications=useCallback(()=>setNotifications(current=>current.map(item=>
    item.read?item:{...item,read:true})),[]);
  const clearNotifications=useCallback(()=>setNotifications([]),[]);
  const workspace=useWorkspace(notifyError,notifyWarning,keepTab);
  const {projects,projectsLoaded,documents,statuses,tick}=workspace;
  const [savedOrder,setSavedOrder]=useState<string[]>(savedSidebarOrder);
  const displayOrder=useMemo(()=>reconcileFileSidebarOrder(savedOrder,projects.map(project=>project.root)),[savedOrder,projects]);
  useEffect(()=>{
    if(!projectsLoaded)return;
    localStorage.setItem('revu-file-sidebar-order',JSON.stringify(displayOrder));
    if(displayOrder.length!==savedOrder.length||displayOrder.some((key,index)=>key!==savedOrder[index]))setSavedOrder(displayOrder);
  },[projectsLoaded,displayOrder,savedOrder]);
  const projectByRoot=new Map(projects.map(project=>[project.root,project]));
  const displayProjects=displayOrder.map(key=>projectByRoot.get(key)).filter((project):project is Project=>!!project);
  const selectedGitProject=projects.find(project=>project.root===gitProjectRoot)??projects[0];
  const githubVisible=panel==='github'||!!windows.github;
  const githubProject=githubProjectRoot
    ? projects.find(project=>project.root===githubProjectRoot)??projects[0]
    : selectedGitProject;
  useEffect(()=>{
    if(!projectsLoaded||(!githubVisible&&!githubProjectRoot))return;
    const root=githubProject?.root??null;
    if(root)localStorage.setItem('revu-github-project',root);
    else localStorage.removeItem('revu-github-project');
    setGithubProjectRoot(root);
  },[projectsLoaded,githubVisible,githubProjectRoot,githubProject?.root]);
  useEffect(()=>{
    if(!projectsLoaded)return;
    const root=selectedGitProject?.root??null;
    if(root)localStorage.setItem('revu-git-project',root);
    else localStorage.removeItem('revu-git-project');
    setGitProjectRoot(root);
  },[projectsLoaded,selectedGitProject?.root]);
  function selectGitProject(target:string|Project){
    const project=typeof target==='string'?projects.find(item=>item.id===target):workspace.adoptProject(target);
    if(project)setGitProjectRoot(project.root);
  }
  const snapshots=useMemo(()=>toolDocuments.flatMap(document=>document.snapshotFile?[document.snapshotFile]:[]),[toolDocuments]);
  const pins=useCodePins(documents,snapshots,tick);
  const codeRequest=useRef(0);
  const lastCodeReview=useRef<typeof reveal>(null);
  const loadPinFile=useRef(workspace.load);loadPinFile.current=workspace.load;
  const editorRef=useRef<monaco.editor.IStandaloneCodeEditor|null>(null);
  const lastFile=useRef(new Map<string,string>());
  const lastToolDocument=useRef<string|null>(null);
  const gitNavigation=useRef(0);
  const openFiles=tabs.map(id=>documents.find(file=>file.id===id)).filter((f):f is OpenFile=>!!f);
  const activeFile=openFiles.find(file=>file.id===activeId);
  const [saveCandidates,setSaveCandidates]=useState<Set<OpenFile>|null>(null);
  const dirtyFiles=documents.filter(file=>file.dirty);
  function openSaveAll(){
    if(!dirtyFiles.length)return;
    if(dirtyFiles.length===1 && panel!=='settings' && dirtyFiles[0]===activeFile){
      void workspace.save(activeFile);
    }else{
      setSaveCandidates(new Set(dirtyFiles));
    }
  }
  const activeToolDocument=toolDocuments.find(document=>document.id===activeId);
  const activeDiff=activeToolDocument?.prDiff;
  useEffect(()=>{if(diffReveal&&diffReveal.id!==activeId)setDiffReveal(undefined);},[diffReveal,activeId]);
  useEffect(()=>window.revu.github.onChange(state=>{
    if(state.status==='signedOut'){
      clearPullSessions();
      closeEditorTabs(toolEditorTabs.filter(tab=>tab.kind==='tool'&&tab.toolDocument.prDiff));
    }
  }),[toolDocuments,activeId]);
  const activeReviewFile=activeFile??activeToolDocument?.snapshotFile;
  const focusReviewChunk=useCallback((file:OpenFile,itemId:string)=>{
    setReviewFilter(current=>current==='all'||current===file.project.id?current:file.project.id);
    setReviewSelected(file.id);
    setReviewReveal(current=>({fileId:file.id,itemId,token:(current?.token??0)+1}));
  },[]);
  function revealFromEditor(itemId:string,mode:ReviewRevealMode){
    if(!activeReviewFile)return;
    if(mode==='show')showReview();
    else setReveal(null);
    focusReviewChunk(activeReviewFile,itemId);
  }
  useEffect(()=>{
    if(!reviewVisible)return;
    for(const {projectId,path} of pins.requiredFiles){
      const project=projects.find(item=>item.id===projectId);
      if(project)void loadPinFile.current(project,path).catch(()=>{});
    }
  },[reviewVisible,projects,pins.requiredFiles]);
  useEffect(()=>{
    if(!reviewVisible||!reveal||!activeReviewFile||activeReviewFile.id!==reveal.id||lastCodeReview.current===reveal)return;
    const placements=pins.byFile.get(reveal.id);
    const placement=reveal.pinId?placements?.find(pin=>pin.id===reveal.pinId)
      :reveal.href?placements?.find(pin=>pin.reference.href===reveal.href):undefined;
    if(!placement)return;
    lastCodeReview.current=reveal;focusReviewChunk(activeReviewFile,placement.chunkId??placement.id);
  },[reviewVisible,reveal,activeReviewFile,pins.byFile,focusReviewChunk]);
  const fileEditorTabs:AppEditorTab[]=openFiles.map(file=>({kind:'file',file,id:file.id,name:file.name,
    title:file.project.name+'/'+file.path,projectName:file.project.name,groupId:file.project.id,dirty:file.dirty,preview:previews.includes(file.id)}));
  const toolEditorTabs:AppEditorTab[]=toolDocuments.map(toolDocument=>({kind:'tool',toolDocument,id:toolDocument.id,name:toolDocument.name,
    preview:toolDocument.preview,
    title:toolDocument.github?toolDocument.github.repository+' @ '+toolDocument.github.branch+' / '+toolDocument.github.path:
      toolDocument.prDiff?toolDocument.prDiff.repo+' #'+toolDocument.prDiff.detail.number+' / '+toolDocument.prDiff.label+' / '+toolDocument.prDiff.file.path:
      toolDocument.gitSnapshot?snapshotLabels(toolDocument.gitSnapshot).title:
      toolDocument.stagedPath?toolDocument.stagedPath+' · Staged':'Other/'+toolDocument.name,projectName:'Other',groupId:null,dirty:false}));
  const editorTabs:AppEditorTab[]=[...fileEditorTabs,...toolEditorTabs];
  const visibleEditorTabs=mixed?editorTabs:otherSelected?toolEditorTabs:fileEditorTabs.filter(tab=>tab.kind==='file'&&tab.file.project.id===projectId);
  const tabScope=mixed?'mixed':otherSelected?'other':projectId;
  useEffect(()=>{
    if(!projectId&&projects.length)setProjectId(projects[0].id);
  },[projects,projectId]);
  useEffect(()=>{
    const documentIds=new Set(documents.map(file=>file.id));const toolIds=new Set(toolDocuments.map(document=>document.id));
    if(tabs.every(id=>documentIds.has(id)))return;
    const activeIndex=activeId?tabs.indexOf(activeId):-1;
    const remaining=tabs.filter(id=>documentIds.has(id));
    dispatchTabs({type:'remove',ids:new Set(tabs.filter(id=>!documentIds.has(id)))});
    if(activeId&&!documentIds.has(activeId)&&!toolIds.has(activeId)){
      const nextId=remaining[Math.min(Math.max(activeIndex,0),remaining.length-1)]??null;
      const next=documents.find(file=>file.id===nextId);
      setActiveId(nextId);setProjectId(next?.project.id??null);setReveal(null);
    }
  },[documents,toolDocuments,tabs,activeId]);
  useEffect(()=>{
    if(mixed)return;
    setOtherSelected(!!activeToolDocument);
  },[mixed,activeToolDocument]);
  useEffect(()=>{
    document.documentElement.dataset.theme=dark?'dark':'light';
    document.documentElement.style.setProperty('--theme-bg',dark?darkThemeColor:lightThemeColor);
    defineRevuThemes(lightThemeColor,darkThemeColor);monaco.editor.setTheme(dark?'revu-dark':'revu-light');
    localStorage.setItem('revu-theme',dark?'dark':'light');
    localStorage.setItem('revu-light-theme-color',lightThemeColor);
    localStorage.setItem('revu-dark-theme-color',darkThemeColor);
  },[dark,lightThemeColor,darkThemeColor]);
  useEffect(()=>localStorage.setItem('revu-show-theme-switcher',String(showThemeSwitcher)),[showThemeSwitcher]);
  useEffect(()=>localStorage.setItem('revu-show-dock-button',String(showDockButton)),[showDockButton]);
  useEffect(()=>{
    localStorage.setItem('revu-sync-sidebar-widths',String(syncWidths));
    localStorage.setItem('revu-sidebar-width',String(widths.shared));
    localStorage.setItem('revu-file-sidebar-width',String(widths.files));
    localStorage.setItem('revu-review-sidebar-width',String(widths.review));
    localStorage.setItem('revu-git-sidebar-width',String(widths.git));
    localStorage.setItem('revu-github-sidebar-width',String(widths.github));
    localStorage.setItem('revu-settings-sidebar-width',String(widths.settings));
  },[syncWidths,widths]);
  useEffect(()=>{
    localStorage.setItem('revu-git-status-width',String(gitDetailWidths.Status));
    localStorage.setItem('revu-git-history-width',String(gitDetailWidths.History));
  },[gitDetailWidths]);
  useEffect(()=>localStorage.setItem('revu-editor-tab-mode',mixed?'mixed':'isolated'),[mixed]);
  useEffect(()=>localStorage.setItem('revu-file-open-mode',previewMode?'preview':'keep'),[previewMode]);
  useEffect(()=>{if(activeId)dispatchTabs({type:'activate',id:activeId});},[activeId]);
  useEffect(()=>localStorage.setItem('revu-file-tab-overflow',fileTabOverflow),[fileTabOverflow]);
  useEffect(()=>setFileTabExpansion(defaultTabExpansion(fileTabOverflow)),[fileTabOverflow,tabScope]);
  useEffect(()=>localStorage.setItem('revu-hide-single-project-tabs',String(hideSingleProjectTabs)),[hideSingleProjectTabs]);
  useEffect(()=>{
    localStorage.setItem('revu-review-split',String(reviewSplit));
    localStorage.setItem('revu-review-chunk-width',String(reviewChunkWidth));
  },[reviewSplit,reviewChunkWidth]);
  useEffect(()=>{
    localStorage.setItem('revu-collapsed-projects',JSON.stringify([...collapsedProjects]));
  },[collapsedProjects]);
  useEffect(()=>{
    localStorage.setItem('revu-expanded-directories',JSON.stringify([...expandedDirectories]));
  },[expandedDirectories]);
  useEffect(()=>{
    const size=Math.max(10,Math.min(24,fontSize));
    const lineHeight=Math.round(size*12/7);
    localStorage.removeItem('revu-editor-font-family');
    localStorage.setItem('revu-editor-font-size',String(size));
    document.documentElement.style.setProperty('--editor-font-size',size+'px');
    document.documentElement.style.setProperty('--editor-line-height',lineHeight+'px');
  },[fontSize]);
  useEffect(()=>localStorage.setItem('revu-chat-placement',chatAtTop?'top':'default'),[chatAtTop]);
  useEffect(()=>{window.revu.setDirty(documents.some(file=>file.dirty));},[documents]);
  useEffect(()=>{
    const valid=new Set(documents.flatMap(file=>[...file.records,...(file.conflict?.records??[])].map(record=>record.id)));
    setExpandedReviewRecords(current=>{
      const next=new Set([...current].filter(id=>valid.has(id)));
      return next.size===current.size?current:next;
    });
  },[documents,tick]);
  useEffect(()=>{
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.ctrlKey&&event.altKey&&!event.metaKey&&!event.shiftKey&&event.key.toLowerCase()==='i'){
        if(event.defaultPrevented||event.isComposing||event.getModifierState('AltGraph')||saveCandidates||
          document.querySelector('dialog[open],[aria-modal="true"]'))return;
        event.preventDefault();event.stopPropagation();
        if(!event.repeat)toggleChat();
        return;
      }
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
        event.preventDefault();if(activeFile&&!saveCandidates)void workspace.save(activeFile);
      }
    };
    window.addEventListener('keydown',onKeyDown,true);
    return()=>window.removeEventListener('keydown',onKeyDown,true);
  });
  function selectFile(file:OpenFile){
    lastFile.current.set(file.project.id,file.id);setOtherSelected(false);setProjectId(file.project.id);setActiveId(file.id);setReveal(null);
  }
  function selectProject(id:string){
    setOtherSelected(false);setProjectId(id);
    const remembered=lastFile.current.get(id);
    const file=openFiles.find(file=>file.id===remembered)??openFiles.find(file=>file.project.id===id);
    setActiveId(file?.id??null);setReveal(null);
  }
  function selectToolDocument(document:ToolDocument){
    lastToolDocument.current=document.id;setOtherSelected(!mixed);setActiveId(document.id);setReveal(null);
  }
  function selectOther(){
    const document=toolDocuments.find(item=>item.id===lastToolDocument.current)??toolDocuments[0];
    if(document)selectToolDocument(document);
  }
  function selectEditorTab(tab:EditorTabItem){
    const item=editorTabs.find(candidate=>candidate.id===tab.id);if(!item)return;
    if(item.kind==='file')selectFile(item.file);else selectToolDocument(item.toolDocument);
  }
  function toggleDirectory(key:string){
    setExpandedDirectories(current=>{
      const next=new Set(current);
      if(next.has(key))next.delete(key);else next.add(key);
      return next;
    });
  }
  function toggleProject(root:string,open:boolean){
    setCollapsedProjects(current=>{
      if(open===!current.has(root))return current;
      const next=new Set(current);if(open)next.delete(root);else next.add(root);return next;
    });
  }
  async function expandAllSubfolders(project:Project,path=''){
    const keys:string[]=path?[project.root+'\n'+path]:[];
    try{
      const entries=await api<Entry[]>('list',{projectId:project.id,path});
      for(const entry of entries){
        if(entry.kind!=='directory')continue;
        const child=path?path+'/'+entry.name:entry.name;
        keys.push(project.root+'\n'+child);
      }
      if(!path)setCollapsedProjects(current=>{const next=new Set(current);next.delete(project.root);return next;});
      setExpandedDirectories(current=>new Set([...current,...keys]));
    }catch(error){notifyError(errorMessage(error));}
  }
  function collapseAllSubfolders(project:Project,path=''){
    const key=project.root+'\n'+path;
    if(!path)setCollapsedProjects(current=>new Set([...current,project.root]));
    setExpandedDirectories(current=>new Set([...current].filter(candidate=>{
      if(candidate===key)return false;
      const childPrefix=key+(path?'/':'');
      if(!candidate.startsWith(childPrefix))return true;
      return candidate.slice(childPrefix.length).includes('/');
    })));
  }
  function toggleReviewPreview(id:string){
    setExpandedReviewRecords(current=>{
      const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next;
    });
  }
  async function addFolder(root?:string){
    if(picking)return;setPicking(true);
    try{
      const project=await workspace.addProject(root);if(!project)return;
      if(root||!mixed||!activeFile)selectProject(project.id);
      setPanel('files');
    }catch(error){notifyError(errorMessage(error));}finally{setPicking(false);}
  }
  const openToolDetail=useCallback((detail:ToolDetailRequest)=>{
    showEditor();
    setToolDocuments(current=>{
      const existing=current.find(document=>document.id===detail.id);
      if(existing){if(existing.model.getValue()!==detail.content)existing.model.setValue(detail.content);return current;}
      const uri=monaco.Uri.parse(`revu-tool-detail:///${encodeURIComponent(detail.sessionId)}/${encodeURIComponent(detail.toolCallId)}.json`);
      const model=monaco.editor.getModel(uri)??monaco.editor.createModel(detail.content,'json',uri);
      if(model.getValue()!==detail.content)model.setValue(detail.content);
      return [...current,{id:detail.id,projectId:detail.projectId,sessionId:detail.sessionId,
        toolCallId:detail.toolCallId,name:detail.fileName,model}];
    });
    lastToolDocument.current=detail.id;setActiveId(detail.id);setOtherSelected(!mixed);setReveal(null);
  },[mixed,showEditor]);
  const updateToolDetail=useCallback((detail:ToolDetailRequest)=>{
    setToolDocuments(current=>{
      const existing=current.find(document=>document.id===detail.id);if(!existing)return current;
      if(existing.model.getValue()!==detail.content)existing.model.setValue(detail.content);
      return current;
    });
  },[]);
  function showFile(file:OpenFile,mode:'select'|'keep'|'preview'='select'){
    dispatchTabs({type:'open',id:file.id,projectId:file.project.id,mixed,mode:file.dirty?'keep':mode});
    selectFile(file);
  }
  async function openGitFile(source:Project,root:string,path:string,review:boolean){
    const request=++gitNavigation.current;
    const absolute=root.replace(/[\\/]$/,'')+'/'+path;
    const withinProject=projectRelativePath(source.root,absolute);
    const located=withinProject===undefined
      ?locateCitation(absolute,source,projects.filter(project=>projectRelativePath(root,project.root)!==undefined))
      :{project:source,path:withinProject};
    try{
      const project=located.project??workspace.adoptProject(await window.revu.git.navigationProject(source.id));
      const filePath=located.project?located.path:path;
      if(request!==gitNavigation.current)return;
      if(review){
        setReviewFilter(project.id);setReviewSelected(project.id+'/'+filePath);showReview();
      }else{
        const file=await workspace.load(project,filePath);
        if(request!==gitNavigation.current||file.model.isDisposed())return;
        setPanel(current=>current==='settings'?null:current);
        showFile(file,'preview');
      }
    }catch(error){if(request===gitNavigation.current)notifyError(errorMessage(error));}
  }
  function showGitPreview(id:string){
    setPreviewRevealId(id);
    lastToolDocument.current=id;setActiveId(id);setOtherSelected(!mixed);setReveal(null);showEditor();
  }
  function openGitHubFile(project:Project,{text,...github}:GitHubFile,keep:boolean){
    const {repository,branch,path,sha}=github;
    const uri=monaco.Uri.from({scheme:'revu-github',path:'/'+project.id+'/'+repository+'/'+sha+'/'+path,query:branch});
    const id=uri.toString();
    const existing=toolDocuments.find(doc=>doc.id===id);
    if(existing){
      if(keep)keepTab(id);
      selectToolDocument(existing);
    }else{
      const model=monaco.editor.getModel(uri)??monaco.editor.createModel(text,undefined,uri);
      const document={id,projectId:project.id,name:path.split('/').at(-1)!,model,github,preview:!keep};
      const previous=toolDocuments.find(doc=>doc.github&&doc.preview);
      setToolDocuments(current=>previous?current.map(doc=>doc===previous?document:doc):[...current,document]);
      previous?.model.dispose();
      selectToolDocument(document);
    }
    showEditor();
  }
  function openPullDiff(doc:GitHubDiffDocument,keep:boolean,focus?:DiffReveal){
    const {id,projectId,snapshot,detail}=doc;
    const existing=toolDocuments.find(item=>item.id===id);
    const uri=monaco.Uri.from({scheme:'revu-pr',path:'/'+snapshot.path,query:id});
    const model=existing?.model??monaco.editor.getModel(uri)??monaco.editor.createModel(snapshot.text,undefined,uri);
    const tab:ToolDocument={id,projectId,model,prDiff:doc,name:snapshot.path.split('/').at(-1)+' #'+detail.number,
      preview:!keep&&(!existing||existing.preview)};
    const replace=existing??toolDocuments.find(item=>item.prDiff&&item.preview);
    setToolDocuments(current=>replace?current.map(item=>item===replace?tab:item):[...current,tab]);
    if(replace&&replace.model!==model)replace.model.dispose();
    selectToolDocument(tab);
    setDiffReveal(focus||!existing?{...focus,id}:undefined);
    showEditor();
  }
  function openStagedPreview(project:Project,root:string,path:string){
    const uri=monaco.Uri.from({scheme:'revu-staged',path:'/'+root.replaceAll('\\','/').replace(/\/$/,'')+'/'+path});
    const id=uri.toString();
    setToolDocuments(current=>{
      if(current.some(document=>document.id===id))return current;
      const model=monaco.editor.getModel(uri)??monaco.editor.createModel('',undefined,uri);
      return [...current,{id,projectId:project.id,stagedPath:path,name:path.split('/').pop()+' · Staged',model}];
    });
    showGitPreview(id);
  }
  function openSnapshotPreview(project:Project,root:string,file:GitSnapshot){
    const stash='entry' in file;
    const uri=monaco.Uri.from({scheme:stash?'revu-stash':'revu-commit',path:'/'+file.path,
      query:JSON.stringify(stash?[root,file.entry.sha]:[root,file.sha,file.parentSha])});
    const id=uri.toString();
    setToolDocuments(current=>{
      if(current.some(document=>document.id===id))return current;
      const model=monaco.editor.getModel(uri)??monaco.editor.createModel(file.text,undefined,uri);
      return [...current,{id,projectId:project.id,gitSnapshot:file,name:snapshotLabels(file).name,model}];
    });
    showGitPreview(id);
  }
  async function openFile(project:Project,path:string,line?:number,mode:'select'|'keep'|'preview'='select'){
    try{
      const file=await workspace.load(project,path);
      if(file.model.isDisposed())return;
      showFile(file,mode);if(line)setReveal({id:file.id,line});
    }catch(error){notifyError(errorMessage(error));}
  }
  function showReviewFile(file:OpenFile){
    showEditor();
    const snapshot=toolDocuments.find(document=>document.id===file.id&&document.snapshotFile);
    if(snapshot)selectToolDocument(snapshot);
    else{
      showFile(file);
    }
  }
  function revealListedPin(file:OpenFile,pin:PinPlacement){
    showReviewFile(file);
    setReveal({id:file.id,line:pin.line,pinId:pin.id});
  }
  function toggleEditorTarget(key:string,project?:Project,path=''){
    if(lastRevealedTab.current===key&&panel==='files'){
      lastRevealedTab.current=null;
      setPanel(null);
      return;
    }
    lastRevealedTab.current=key;
    setPanel('files');
    if(project&&path)expandTreePath(project,path);
    setTreeTarget({projectId:project?.id??null,path,token:performance.now(),fromEditor:true});
  }
  function expandTreePath(project:Project,path:string,directory=false){
    toggleProject(project.root,true);
    const parts=path.split('/').filter(Boolean);
    const folders=directory?parts:parts.slice(0,-1);
    if(folders.length)setExpandedDirectories(current=>{
      const next=new Set(current);
      for(let i=1;i<=folders.length;i++)next.add(project.root+'\n'+folders.slice(0,i).join('/'));
      return next;
    });
  }
  async function gotoReference(projectId:string,target:CiteTarget){
    const chat=projects.find(item=>item.id===projectId);if(!chat)return;
    const located=locateCitation(target.path,chat,projects),project=located.project;
    try{
      if(!project){await api('revealExternalCitation',{projectId,path:located.path,directory:!!target.directory});return;}
      focusWindow('main');
      const path=located.path.replace(/\/$/,'').replace(/^\.$/,'');
      await api('checkCitation',{projectId:project.id,path,directory:!!target.directory});
      setPanel('files');expandTreePath(project,path,target.directory);
      setTreeTarget({projectId:project.id,path,token:performance.now()});
      if(target.directory){selectProject(project.id);return;}
      const file=await workspace.load(project,path);
      if(file.model.isDisposed())return;
      showFile(file,'preview');
      if(target.snapshot?.customType==='cite_diff'){
        setReveal({id:file.id,line:target.snapshot.startLine,diff:target.snapshot});
      }else if(target.line){
        setReveal({id:file.id,line:target.line,lastLine:target.lastLine??target.line});
      }
    }catch(error){notifyError(errorMessage(error));}
  }
  async function openCode(target:PinTarget){
    const request=++codeRequest.current;
    const {source,reference}=target;
    const project=projects.find(item=>item.id===source.projectId);if(!project)return;
    const {path,hash,revision,startLine,href}=reference;
    const encoding=reference.encoding??'utf-8';
    try{
      const file=encoding==='utf-8'?await workspace.load(project,path).catch(()=>undefined):undefined;
      const placement=file?placementsFor(file,target):undefined;
      if(file&&placement!==undefined&&(placement.length||file.computing)){
        if(request!==codeRequest.current||!pins.selectReference(target))return;
        showEditor();
        if(!isDetached('review'))setPanel('review');
        showFile(file);
        setReveal({id:file.id,line:startLine,href});return;
      }
      const id=JSON.stringify(['code-snapshot',project.id,path,hash,encoding]);
      let document=toolDocuments.find(item=>item.id===id);
      const snapshot=document?.snapshotFile?.synced??await api<Snapshot>('codeSnapshot',{projectId:project.id,path,hash,revision,encoding});
      if(request!==codeRequest.current)return;
      if(reference.endLine>codeLineCount(snapshot.text)){
        notifyWarning(`Code reference is outside the source file: ${path}:${startLine}–${reference.endLine}.`);
        return;
      }
      if(!pins.selectReference(target))return;
      if(!document){
        const name=path.split('/').at(-1)!;
        const model=monaco.editor.createModel(snapshot.text,undefined,monaco.Uri.from({scheme:'revu-code-snapshot',path:`/${project.id}/${hash}/${encoding}/${path}`}));
        const snapshotFile:OpenFile={
          id,project,path,name,model,synced:snapshot,draftExists:true,baseline:'',baselineExists:false,dirty:false,version:1,
          reviewText:snapshot.text,chunks:[],records:[],computing:false,syncing:false,saving:false,diffError:'',subscription:{dispose(){}},
        };
        const label=`${name} · ${revision?.slice(0,7)??'Snapshot'}${encoding==='gb18030'?' · GB18030':''}`;
        document={id,projectId:project.id,sessionId:source.sessionId,toolCallId:'',name:label,model,snapshotFile};
        const opened=document;setToolDocuments(current=>[...current,opened]);
      }
      showEditor();if(!isDetached('review'))setPanel('review');
      selectToolDocument(document);setReveal({id,line:startLine,href});
    }catch{if(request===codeRequest.current)notifyWarning(`Code reference expired: ${path}:${startLine}. The original version is unavailable.`);}
  }
  const openPinSource=({source}:PinTarget)=>{
    showChat();
    setAgentNavigation(current=>({projectId:source.projectId,sessionId:source.sessionId,messageId:source.messageId,token:(current?.token??0)+1}));
  };
  function closeEditorTabs(targets:AppEditorTab[]){
    if(!targets.length)return;
    const fileTargets=targets.flatMap(target=>target.kind==='file'?[target.file]:[]);
    if(fileTargets.some(file=>file.saving||file.syncing))return;
    const dirty=fileTargets.filter(file=>file.dirty);
    if(dirty.length&&!window.confirm(`${dirty.length} tab${dirty.length===1?' has':'s have'} unsaved changes. Discard the draft${dirty.length===1?'':'s'} and close?`))return;
    const closing=new Set(targets.map(file=>file.id));
    for(const file of dirty){
      file.records=[];file.chunks=[];file.draftExists=file.synced.exists;
      file.model.setValue(file.synced.text);file.dirty=false;
    }
    const remainingFiles=openFiles.filter(file=>!closing.has(file.id));
    for(const file of fileTargets){
      if(lastFile.current.get(file.project.id)!==file.id)continue;
      const sibling=remainingFiles.find(item=>item.project.id===file.project.id);
      if(sibling)lastFile.current.set(file.project.id,sibling.id);else lastFile.current.delete(file.project.id);
    }
    if(activeId&&closing.has(activeId)){
      const candidates=visibleEditorTabs.filter(tab=>!closing.has(tab.id));
      const index=Math.max(0,visibleEditorTabs.findIndex(tab=>tab.id===activeId));
      const next=candidates[Math.min(index,candidates.length-1)];
      if(next)selectEditorTab(next);
      else if(!mixed&&otherSelected){
        const fallback=remainingFiles.find(file=>file.project.id===projectId)??remainingFiles[0];
        if(fallback)selectFile(fallback);else{setOtherSelected(false);setActiveId(null);}
      }else setActiveId(null);
    }
    dispatchTabs({type:'remove',ids:closing});
    const closedTools=toolDocuments.filter(document=>closing.has(document.id));
    setToolDocuments(current=>current.filter(document=>!closing.has(document.id)));
    for(const document of closedTools)document.model.dispose();
    if(lastToolDocument.current&&closing.has(lastToolDocument.current))lastToolDocument.current=null;
  }
  const closeEditorTab=(tab:EditorTabItem)=>{
    const item=editorTabs.find(candidate=>candidate.id===tab.id);if(item)closeEditorTabs([item]);
  };
  const tabContext=(tab:EditorTabItem,action:TabContextAction)=>{
    const item=editorTabs.find(candidate=>candidate.id===tab.id);if(!item)return;
    closeEditorTabs(fileMenuTargets(editorTabs,item,action,mixed));
  };
  async function projectMenu(event:React.MouseEvent,project?:Project){
    event.preventDefault();
    const action=await api<string|null>('tabMenu',{scope:project?'project':'other'});
    if(action==='folder'&&project)void closeProject(project);
    if(action==='close')closeEditorTabs(editorTabs.filter(tab=>tab.groupId===(project?.id??null)));
    if(action==='closeAll')closeEditorTabs(editorTabs);
  }
  async function closeProject(project:Project){
    const affected=documents.filter(file=>file.project.id===project.id);
    if(affected.some(file=>file.saving||file.syncing)){notify('warning','Wait for active file operations before closing the folder.');return;}
    const dirty=affected.filter(file=>file.dirty);
    if(dirty.length&&!window.confirm(`${project.name} has ${dirty.length} unsaved file${dirty.length===1?'':'s'}. Discard the drafts and close the folder?`))return;
    try{
      await api('removeProject',{projectId:project.id});
      updateFileProjects({closed:[project.id],restored:[]});
    }catch(error){notifyError(errorMessage(error));}
  }
  function updateFileProjects({closed,restored}:WorktreeProjectChanges){
    if(!closed.length)return;
    const ids=new Set(closed);
    for(const project of projects.filter(item=>ids.has(item.id))){
      workspace.forgetProject(project);
      lastFile.current.delete(project.id);
    }
    for(const {project} of restored)workspace.adoptProject(project);
    const removedFiles=documents.filter(file=>ids.has(file.project.id));
    dispatchTabs({type:'remove',ids:new Set(removedFiles.map(file=>file.id))});
    const closedTools=toolDocuments.filter(doc=>doc.projectId && ids.has(doc.projectId));
    const removedTools=new Set(closedTools.map(doc=>doc.id));
    setToolDocuments(current=>current.filter(doc=>!removedTools.has(doc.id)));
    for(const doc of closedTools)doc.model.dispose();
    if(lastToolDocument.current && removedTools.has(lastToolDocument.current))lastToolDocument.current=null;
    if((activeFile && ids.has(activeFile.project.id)) || (activeToolDocument && removedTools.has(activeToolDocument.id))){
      const next=openFiles.find(file=>!ids.has(file.project.id));
      const nextTool=toolDocuments.find(doc=>!removedTools.has(doc.id));
      if(next)selectFile(next);else if(nextTool)selectToolDocument(nextTool);else setActiveId(null);
    }
    if(projectId && ids.has(projectId)){
      const replacement=restored.find(item=>item.previousId===projectId)?.project;
      if(replacement)selectProject(replacement.id);
      else setProjectId(openFiles.find(file=>!ids.has(file.project.id))?.project.id??projects.find(p=>!ids.has(p.id))?.id??null);
    }
    const gitReplacement=restored.find(item=>item.previousId===selectedGitProject?.id);
    if(gitReplacement)setGitProjectRoot(gitReplacement.project.root);
    const githubReplacement=restored.find(item=>item.previousId===githubProject?.id);
    if(githubReplacement&&githubProjectRoot)setGithubProjectRoot(githubReplacement.project.root);
  }
  const sidebarWidth=panel?(syncWidths?widths.shared:widths[panel]):0;
  const resizeSidebar=(width:number)=>{
    if(!panel)return;
    setWidths(current=>syncWidths?{...current,shared:width}:{...current,[panel]:width});
  };
  const changeWidthSync=(value:boolean)=>{
    setWidths(current=>value
      ? {...current,shared:panel?current[panel]:current.shared}
      : {...current,files:current.shared,review:current.shared,git:current.shared,github:current.shared,settings:current.shared});
    setSyncWidths(value);
  };
  const showProjectBar=!mixed&&(!hideSingleProjectTabs||projects.length>1||toolDocuments.length>0);
  return <GitHubDiffProvider active={activeDiff} onOpen={openPullDiff}>
  <div className={'app '+(agentOpen&&!windows.chat?'agent-open':'')}>
    <WindowControls onSave={openSaveAll} saveDisabled={!dirtyFiles.length||dirtyFiles.every(file=>file.saving)}
      saving={dirtyFiles.some(file=>file.saving)}/>
    {saveCandidates&&<SaveAllDialog files={dirtyFiles.filter(file=>saveCandidates.has(file))}
      onClose={()=>setSaveCandidates(null)} onApply={workspace.applyFileChanges}/>}
    {windows.review&&<PanelWindowControls panel="review" maximized={reviewMaximized} targetWindow={windows.review}/>}
    {windows.git&&<PanelWindowControls panel="git" maximized={gitMaximized} targetWindow={windows.git}/>}
    {windows.github&&<PanelWindowControls panel="github" maximized={githubMaximized} targetWindow={windows.github}/>}
    {windows.chat&&<PanelWindowControls panel="chat" maximized={chatMaximized} targetWindow={windows.chat}/>}
    <Sidebar chatAtTop={chatAtTop} panel={panel} setPanel={setPanel} dark={dark} toggleTheme={()=>setDark(!dark)}
      showThemeSwitcher={showThemeSwitcher}
      showDock={showDockButton&&!!(windows.review||windows.chat||windows.git||windows.github)} onDockAll={dockAll}
      reviewDetached={!!windows.review} chatDetached={!!windows.chat}
      onFocusReview={()=>focusWindow('review')}
      gitDetached={!!windows.git} onFocusGit={()=>focusWindow('git')}
      githubDetached={!!windows.github} onFocusGitHub={()=>focusWindow('github')}
      agentOpen={agentOpen} toggleAgent={toggleChat}
      notificationCount={notifications.filter(item=>!item.read).length} notificationsOpen={notificationsOpen}
      toggleNotifications={()=>setNotificationsOpen(open=>!open)}/>
    <NotificationCenter notifications={notifications} open={notificationsOpen}
      onClose={()=>setNotificationsOpen(false)} onDismissToast={dismissToast}
      onDelete={deleteNotification} onActivate={activateNotification} onReadAll={readAllNotifications} onClear={clearNotifications}/>
    {panel==='files'&&<FileSidebar width={sidebarWidth} projects={displayProjects} order={displayOrder}
      onMove={(source,target,after)=>setSavedOrder(moveFileSidebarItem(displayOrder,source,target,after))}
      tabs={editorTabs} activeFile={activeFile} activeId={activeId} onCite={cite} target={treeTarget}
      mixed={mixed} picking={picking} collapsedProjects={collapsedProjects} expandedDirectories={expandedDirectories}
      onResize={resizeSidebar} onAddFolder={addFolder} onSelectTab={selectEditorTab} onKeep={keepTab}
      onOpenFile={(project,path,keep)=>{
        const mode=keep?'keep':previewMode?'preview':'select';
        treeOpens.current=treeOpens.current.then(()=>openFile(project,path,undefined,mode));
      }} onCloseProject={project=>void closeProject(project)}
      onExpandAllSubfolders={(project,path)=>void expandAllSubfolders(project,path)} onCollapseAllSubfolders={collapseAllSubfolders}
      onProjectToggle={toggleProject} onDirectoryToggle={toggleDirectory} onError={notifyError}/>}
    {reviewVisible&&<ReviewDashboard projects={projects} documents={documents} snapshots={snapshots} statuses={statuses}
      detachedWindow={windows.review} onToggleWindow={()=>toggleWindow('review')}
      filter={reviewFilter} selected={reviewSelected} onFilterChange={setReviewFilter} onSelectedChange={setReviewSelected}
      revealTarget={reviewReveal}
      expandedRecords={expandedReviewRecords} onToggleReviewPreview={(file,itemId,line)=>{
        void openFile(file.project,file.path,line);toggleReviewPreview(itemId);
      }}
      width={sidebarWidth} onResize={resizeSidebar} onOpen={openFile} onAction={workspace.act}
      onChunkGoto={(file,itemId,line)=>{
        showReviewFile(file);
        focusReviewChunk(file,itemId);
        setReveal({id:file.id,line});
      }}
      onGoto={(project,path,line)=>{showEditor();void openFile(project,path,line);}}
      onOpenSnapshot={fileId=>{const document=toolDocuments.find(item=>item.id===fileId);if(document)selectToolDocument(document);}}
      onBulk={workspace.bulk} onFileBulk={workspace.bulkFile}
      pinsByFile={pins.byFile} keptIds={pins.keptIds} onPinAction={pins.updatePiece} onPinSource={openPinSource} onRevealPin={revealListedPin}
      split={reviewSplit} onSplitChange={setReviewSplit}
      chunkWidth={reviewChunkWidth} onChunkResize={setReviewChunkWidth}/>}
    {gitVisible&&<GitPage projects={projects} projectId={selectedGitProject?.id??null} onProjectChange={selectGitProject}
      onOpenWorktree={project=>{selectProject(workspace.adoptProject(project).id);setPanel('files');focusWindow('main');}}
      onWorktreeProjects={updateFileProjects}
      onWorkingFile={(project,root,path,review)=>void openGitFile(project,root,path,review)} onStagedPreview={openStagedPreview} onSnapshotPreview={openSnapshotPreview}
      hasUnsavedFile={(root,path)=>documents.some(file=>file.dirty && projectRelativePath(root,file.project.root+'/'+file.path)===path)}
      width={syncWidths?widths.shared:widths.git} onResize={width=>setWidths(current=>syncWidths?{...current,shared:width}:{...current,git:width})}
      detailWidths={gitDetailWidths} onDetailResize={(view,width)=>setGitDetailWidths(current=>({...current,[view]:width}))}
      detachedWindow={windows.git} onToggleWindow={()=>void toggleWindow('git')} notify={notify}/>}
    {githubVisible&&<GitHubPage width={sidebarWidth} onResize={resizeSidebar}
      projects={projects} project={githubProject} onProjectChange={setGithubProjectRoot} onGitHubFile={openGitHubFile}
      onOpenGit={id=>{
        selectGitProject(id);
        if(isDetached('git'))focusWindow('git');
        else {setPanel('git');focusWindow('main');}
      }}
      detachedWindow={windows.github} onToggleWindow={()=>void toggleWindow('github')}/>}
    {panel==='settings'&&<SettingsSidebar width={sidebarWidth} onResize={resizeSidebar}
      category={settingsCategory} onCategoryChange={setSettingsCategory}/>}
    {panel==='settings'?<SettingsPage closeToTray={closeToTray} onCloseToTrayChange={changeCloseToTray} chatAtTop={chatAtTop} onChatAtTopChange={setChatAtTop} chatToolbar={chatToolbar} category={settingsCategory} syncWidths={syncWidths} onChange={changeWidthSync}
      mixed={mixed} onModeChange={setMixed} hideSingleProjectTabs={hideSingleProjectTabs}
      onHideSingleProjectTabsChange={setHideSingleProjectTabs} fontSize={fontSize}
      previewMode={previewMode} onPreviewModeChange={setPreviewMode}
      onFontSizeChange={setFontSize} onResetEditor={()=>{
        setMixed(false);setHideSingleProjectTabs(false);setFileTabOverflow('scroll');setPreviewMode(false);setFontSize(14);
      }}
      fileTabOverflow={fileTabOverflow} onFileTabOverflowChange={setFileTabOverflow}
      dark={dark} onThemeChange={setDark} showThemeSwitcher={showThemeSwitcher}
      showDockButton={showDockButton} onShowDockButtonChange={setShowDockButton}
      lightThemeColor={lightThemeColor} darkThemeColor={darkThemeColor}
      onLightThemeColorChange={setLightThemeColor} onDarkThemeColorChange={setDarkThemeColor}
      onResetThemeColors={()=>{setLightThemeColor('#FFFFFF');setDarkThemeColor('#191919');}}
      onShowThemeSwitcherChange={setShowThemeSwitcher}/>:<>
    <main className="main">
      {(projects.length>0||toolDocuments.length>0)&&<ScrollbarScope>
        {showProjectBar&&<div className="project-bar"><div className="project-tabs" aria-label="Project tabs">
          {displayProjects.map(project=><button key={project.id} className={'project-tab '+(!otherSelected&&project.id===projectId?'active':'')}
            aria-pressed={!otherSelected&&project.id===projectId} onClick={()=>selectProject(project.id)} onDoubleClick={()=>toggleEditorTarget('project:'+project.id,project)} onContextMenu={event=>void projectMenu(event,project)}>
            <Icon name="projectFolder" size={14}/><span>{project.name}</span>
            {documents.some(file=>file.project.id===project.id&&file.dirty)&&<span className="dirty-dot"/>}
          </button>)}
          {!!toolDocuments.length&&<button className={'project-tab '+(otherSelected?'active':'')} aria-pressed={otherSelected} onClick={selectOther} onDoubleClick={()=>toggleEditorTarget('group:other')} onContextMenu={event=>void projectMenu(event)}>
            <Icon name="projectFolder" size={14}/><span>Other</span>
          </button>}
        </div></div>}
        <TabBar tabs={visibleEditorTabs} activeId={activeId} onSelect={selectEditorTab} onClose={closeEditorTab}
          onContextAction={tabContext} onDoubleClick={tab=>{
            if(tab.preview){lastRevealedTab.current=null;keepTab(tab.id);return;}
            const item=visibleEditorTabs.find(entry=>entry.id===tab.id);
            if(item?.kind==='file')toggleEditorTarget(tab.id,item.file.project,item.file.path);
            else toggleEditorTarget(tab.id);
          }}
          mixed={mixed} overflowMode={fileTabOverflow} expansion={fileTabExpansion}
          onExpansionChange={setFileTabExpansion}
          underWindowControls={!showProjectBar}/>
      </ScrollbarScope>}
      {activeFile?<>
        <div className="breadcrumb"><span>{activeFile.project.name}</span><span>/</span><span>{activeFile.path}</span></div>
        {(activeFile.reason||activeFile.diffError)&&<div className="review-warning">{activeFile.reason||activeFile.diffError}</div>}
        <div className="editor-container"><EditorArea selectedChunkId={reviewReveal?.fileId===activeFile.id?reviewReveal.itemId:undefined} file={activeFile} dark={dark} editorRef={editorRef} onCite={cite}
          onStageFinished={(file,error)=>{
            signalGitIndexChange(file.project.id);
            if(error)notify('warning',error);
          }}
          tick={tick} onAction={workspace.act} onReviewReveal={revealFromEditor}
          expandedRecords={expandedReviewRecords} onToggleReviewPreview={toggleReviewPreview}
          reveal={reveal?.id===activeFile.id?reveal:undefined} pins={pins.byFile.get(activeFile.id)} keptIds={pins.keptIds}
          onPinAction={pins.updatePiece} onPinSource={openPinSource}
          fontSize={fontSize}/></div>
        <footer className="status-bar"><span>{activeFile.dirty?'Unsaved':'Saved'}
          {activeFile.conflict?' · Unmerged':''}
          {activeFile.computing?' · Updating diff…':''}</span>
          <span>{activeFile.model.getLanguageId()}<span className="status-divider">UTF-8{activeFile.synced.bom?' BOM':''}</span></span></footer>
      </>:activeToolDocument?<>
        <div className="breadcrumb">{activeDiff ? <>
          <span>{activeDiff.repo.split('/').at(-1)} #{activeDiff.detail.number}</span><span>/</span>
          <span>{activeDiff.label}</span>
          {activeDiff.file.path.split('/').flatMap((part,index)=>[
            <span key={'separator-'+index}>/</span>,<span key={index}>{part}</span>
          ])}
        </> : activeToolDocument.github ? <>
          <span>{activeToolDocument.github.repository.split('/').at(-1)}@{activeToolDocument.github.branch}</span>
          {activeToolDocument.github.path.split('/').flatMap((part,index)=>[
            <span key={'separator-'+index}>/</span>,<span key={index}>{part}</span>
          ])}
        </> : <>
          <span>{activeToolDocument.snapshotFile?.project.name??'Other'}</span><span>/</span>
          <span>{activeToolDocument.gitSnapshot?.path??activeToolDocument.stagedPath??activeToolDocument.snapshotFile?.path??activeToolDocument.name}</span>
        </>}</div>
        <div className="editor-container">{activeToolDocument.snapshotFile
          ?<EditorArea selectedChunkId={reviewReveal?.fileId===activeToolDocument.id?reviewReveal.itemId:undefined} file={activeToolDocument.snapshotFile} dark={dark} editorRef={editorRef} fontSize={fontSize} tick={tick}
            onAction={workspace.act} onReviewReveal={revealFromEditor}
            expandedRecords={expandedReviewRecords} onToggleReviewPreview={toggleReviewPreview}
            readOnly reveal={reveal?.id===activeToolDocument.id?reveal:undefined} pins={pins.byFile.get(activeToolDocument.id)} keptIds={pins.keptIds}
            onPinAction={pins.updatePiece} onPinSource={openPinSource}/>
          :activeDiff
            ?<GitHubDiffEditor key={activeDiff.id} doc={activeDiff} model={activeToolDocument.model}
              reveal={diffReveal?.id===activeDiff.id?diffReveal:undefined} onRevealed={finishDiffReveal}
              dark={dark} editorRef={editorRef} fontSize={fontSize}/>
          :activeToolDocument.gitSnapshot
            ?<GitSnapshotEditor key={activeToolDocument.id} preview={activeToolDocument.gitSnapshot} model={activeToolDocument.model}
              onRevealFirst={previewRevealId===activeToolDocument.id?finishPreviewReveal:undefined} readOnlyMessage={'entry' in activeToolDocument.gitSnapshot?'The stashed version is read-only.':'The committed version is read-only.'} dark={dark} editorRef={editorRef} fontSize={fontSize}/>
          :activeToolDocument.stagedPath
            ?<StagedFileEditor key={activeToolDocument.id} projectId={activeToolDocument.projectId} path={activeToolDocument.stagedPath} model={activeToolDocument.model} dark={dark} editorRef={editorRef} fontSize={fontSize}
              onRevealFirst={previewRevealId===activeToolDocument.id?finishPreviewReveal:undefined}/>
            :<ReadonlyEditor model={activeToolDocument.model} dark={dark} editorRef={editorRef} fontSize={fontSize}
              readOnlyMessage={activeToolDocument.github?'GitHub files are read-only.':undefined}/>}</div>
        <footer className="status-bar"><span>Read-only</span><span>
          {activeToolDocument.github||activeDiff||activeToolDocument.gitSnapshot||activeToolDocument.stagedPath
            ?activeToolDocument.model.getLanguageId():activeToolDocument.snapshotFile?.model.getLanguageId()??'JSON'}
          <span className="status-divider">{activeDiff?'GitHub · '+activeDiff.label:activeToolDocument.github?'GitHub · '+activeToolDocument.github.sha.slice(0,7)
            :activeToolDocument.gitSnapshot?('entry' in activeToolDocument.gitSnapshot?'Stash '+activeToolDocument.gitSnapshot.entry.index:activeToolDocument.gitSnapshot.shortSha)
            :(activeToolDocument.stagedPath?'Staged':(activeToolDocument.snapshotFile?.synced.encoding??'utf-8').toUpperCase())}</span>
        </span></footer>
      </>:<div className="empty-state">
        {projects.length?<span className="empty-project-hint">Select a file from the sidebar</span>
          :<button className="open-folder-button" onClick={()=>void addFolder()} disabled={picking}><Icon name="openFolder" size={19}/>{picking?'Opening…':'Open Folder'}</button>}
        <div className="shortcut-hint"><kbd>Ctrl</kbd> + <kbd>S</kbd><span>Save</span><i/><kbd>Ctrl</kbd> + <kbd>F</kbd><span>Find</span></div>
      </div>}
    </main>
    </>}
    <AgentChat detachedWindow={windows.chat} onToggleWindow={()=>toggleWindow('chat')} focusComposerRequest={focusComposerRequest}
      hiddenToolbarButtons={chatToolbar.hidden} citeRequest={citeRequest} onGoto={gotoReference} tokenizeSnapshot={tokenizeSnapshot}
      onOpenSettings={()=>{setSettingsCategory('chat');setPanel('settings');focusWindow('main');}} open={agentOpen} projectsLoaded={projectsLoaded} projects={projects} activeProjectId={projectId}
      dirtyProjectIds={new Set(documents.filter(file=>file.dirty).map(file=>file.project.id))}
      width={agentWidth} onResize={setAgentWidth}
      onResizeEnd={value=>localStorage.setItem('revu-agent-width',String(value))} notify={notify}
      navigationRequest={agentNavigation} onNotice={handleAgentNotice}
      onProjectAdded={workspace.adoptProject}
      onPinSession={pins.selectSession} onShowPins={pins.selectSource} onOpenCode={target=>void openCode(target)} visiblePinSource={pins.visiblePinSource}
      onOpenToolDetail={openToolDetail} onUpdateToolDetail={updateToolDetail}/>
  </div></GitHubDiffProvider>;
}
