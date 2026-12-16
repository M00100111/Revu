import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {CustomAction,CustomCatalog,CustomProvider} from '../shared/piCustom';
import type { GitCommandRecord, GitPageApi } from '../shared/gitPage';
import type { Project } from '../shared/types';
import type {PanelWindow,PanelWindowApi} from '../shared/panelWindows';
import type {PiAuthMethod,PiOAuthAction,PiOAuthUpdate,PiProviderAction,PiProviderDetail,PiProviderField} from '../shared/piTypes';
import type {GitHubAuthState} from '../shared/githubAuth';
import type {GitHubApi} from '../shared/github';
import type {PiExtensionPending,PiExtensionReply} from '../shared/piTypes';
import type { PiRuntimeConfig,PiRuntimeInfo,PiRuntimeChange, PiTrustSaveResponse, PiProjectTrust, PiSlashCommand, PiTrustChoice, PiAgentRequest, PiCompactionConfiguration, PiCompactionResponse, PiContextProjection, PiDirectBashState, PiDiscoveredSessionResponse, PiEntriesResponse, PiForkResponse, PiModelDefaults, PiModelSummary, PiProviderStatus, PiQueueState, PiSessionCatalog, PiSessionFolderResult, PiSessionHistoryResponse, PiSessionInfo, PiSessionScope, PiSessionSearchResult, PiSessionSnapshot, PiSessionSort, PiSessionTreeResponse, PiThinkingLevel, PiQuickNavigation, PiTreeNavigationResponse, RevuPiEvent } from '../shared/piTypes';

import type {PiChatSettings,PiChatSettingChange} from '../shared/piTypes';

const agentInvoke=<T>(body:PiAgentRequest)=>ipcRenderer.invoke('revu:agent',body) as Promise<{ok:boolean;value?:T;error?:string}>;

async function gitInvoke<T>(action:string,projectId:string,...args:unknown[]):Promise<T> {
  const result = await ipcRenderer.invoke('revu:git',action,projectId,...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const git:GitPageApi={
  beginWorktreeManager:id=>gitInvoke('beginWorktreeManager',id),
  endWorktreeManager:id=>gitInvoke('endWorktreeManager',id),
  worktrees:(id,currentProjectId)=>gitInvoke('worktrees',id,currentProjectId),
  previewWorktreePrune:id=>gitInvoke('previewWorktreePrune',id),
  chooseWorktreeDirectory:(id,mode,initial)=>gitInvoke('chooseWorktreeDirectory',id,mode,initial),
  validateWorktreeCreate:(id,request)=>gitInvoke('validateWorktreeCreate',id,request),
  createWorktree:(id,request,open)=>gitInvoke('createWorktree',id,request,open),
  validateWorktreePath:(id,mode,source,destination)=>gitInvoke('validateWorktreePath',id,mode,source,destination),
  openWorktree:(id,path)=>gitInvoke('openWorktree',id,path),
  openBranchWorktree:(id,branch,path,onlyIfOpen)=>gitInvoke('openBranchWorktree',id,branch,path,onlyIfOpen),
  worktreeAction:(id,action)=>gitInvoke('worktreeAction',id,action),
  graph:(id,query)=>gitInvoke('graph',id,query),
  commitChanges:(id,sha,parent)=>gitInvoke('commitChanges',id,sha,parent),
  commitFilePreview:(id,sha,parent,path)=>gitInvoke('commitFilePreview',id,sha,parent,path),
  commitAction:(id,action,executionId)=>gitInvoke('commitAction',id,action,executionId),
  integration:(id,action,executionId)=>gitInvoke('integration',id,action,executionId),
  stashes:id=>gitInvoke('stashes',id),
  stashFiles:(id,sha)=>gitInvoke('stashFiles',id,sha),
  stashDiff:(id,sha,path)=>gitInvoke('stashDiff',id,sha,path),
  stashFilePreview:(id,sha,path)=>gitInvoke('stashFilePreview',id,sha,path),
  stashAction:(id,action)=>gitInvoke('stashAction',id,action),
  branches:id=>gitInvoke('branches',id),
  branchAction:(id,action)=>gitInvoke('branchAction',id,action),
  pushBranches:(id,rows,executionId)=>gitInvoke('pushBranches',id,rows,executionId),
  status:id=>gitInvoke('status',id),
  statusAction:(id,action)=>gitInvoke('statusAction',id,action),
  commits:(id,skip)=>gitInvoke('commits',id,skip),
  stagedPreview:(id,path)=>gitInvoke('stagedPreview',id,path),
  stageChunk:(id,path,request)=>gitInvoke('stageChunk',id,path,request),
  unstageChunk:(id,path,version,chunk)=>gitInvoke('unstageChunk',id,path,version,chunk),
  navigationProject:id=>gitInvoke('navigationProject',id),
  watchGitWorktree:id=>gitInvoke('watchGitWorktree',id??''),
  onGitWorktreeChanged:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,id:string)=>listener(id);
    ipcRenderer.on('revu:git-worktree-changed',receive);
    return ()=>ipcRenderer.removeListener('revu:git-worktree-changed',receive);
  },
  inspect:id=>gitInvoke('inspect',id),
  initialize:id=>gitInvoke('initialize',id),
  getConfig:id=>gitInvoke('getConfig',id),
  saveConfig:(id,original,edited)=>gitInvoke('saveConfig',id,original,edited),
  fetch:(id,source,executionId)=>gitInvoke('fetch',id,source,executionId),
  history:id=>gitInvoke('history',id),
  latestManual:id=>gitInvoke('latestManual',id),
  setHistoryLimit:limit=>gitInvoke('setHistoryLimit','',limit),
  onCommand:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,record:GitCommandRecord)=>listener(record);
    ipcRenderer.on('revu:git-command',receive);
    return ()=>ipcRenderer.removeListener('revu:git-command',receive);
  },
};

const github:GitHubApi={
  remotes:id=>ipcRenderer.invoke('revu:github','remotes',id),
  repository:fullName=>ipcRenderer.invoke('revu:github','repository',fullName),
  openPullCount:name=>ipcRenderer.invoke('revu:github','openPullCount',name),
  recentPushes:(name,defaultBranch,branches)=>ipcRenderer.invoke('revu:github','recentPushes',name,{defaultBranch,branches}),
  afterPush:(id,targets,suggestSince)=>ipcRenderer.invoke('revu:github','afterPush',id,{targets,suggestSince}),
  pullRequests:(name,filter,after)=>ipcRenderer.invoke('revu:github','pullRequests',name,filter,after),
  pullCommits:(name,number,after)=>ipcRenderer.invoke('revu:github','pullCommits',name,number,after),
  pullFiles:(name,number)=>ipcRenderer.invoke('revu:github','pullFiles',name,number),
  pullDiff:(name,number,input)=>ipcRenderer.invoke('revu:github','pullDiff',name,number,input),
  comment:(name,number,input)=>ipcRenderer.invoke('revu:github','comment',name,number,input),
  changedFiles:(name,range)=>ipcRenderer.invoke('revu:github','changedFiles',name,range),
  pullThreads:(name,number)=>ipcRenderer.invoke('revu:github','pullThreads',name,number),
  pendingReview:(name,number)=>ipcRenderer.invoke('revu:github','pendingReview',name,number),
  setFileViewed:(name,pullId,path,viewed)=>ipcRenderer.invoke('revu:github','setFileViewed',name,pullId,path,viewed),
  submitReview:(name,number,input)=>ipcRenderer.invoke('revu:github','submitReview',name,number,input),
  branches:name=>ipcRenderer.invoke('revu:github','branches',name),
  directory:(name,sha,path)=>ipcRenderer.invoke('revu:github','directory',name,sha,path),
  entryCommits:(name,sha,paths)=>ipcRenderer.invoke('revu:github','entryCommits',name,sha,paths),
  blob:(name,sha)=>ipcRenderer.invoke('revu:github','blob',name,sha),
  manageAccess:repo=>ipcRenderer.invoke('revu:github','manageAccess',repo),
  onConfigChanged:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,id:string)=>listener(id);
    ipcRenderer.on('revu:github-config-changed',receive);
    return ()=>ipcRenderer.removeListener('revu:github-config-changed',receive);
  },
  onPushRefresh:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,repo:string)=>listener(repo);
    ipcRenderer.on('revu:github-push-refresh',receive);
    return ()=>ipcRenderer.removeListener('revu:github-push-refresh',receive);
  },
  run:action=>ipcRenderer.invoke('revu:github',action),
  onChange:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,state:GitHubAuthState)=>listener(state);
    ipcRenderer.on('revu:github-changed',receive);
    return ()=>ipcRenderer.removeListener('revu:github-changed',receive);
  }
};

const panels:PanelWindowApi={
  focus:target=>ipcRenderer.invoke('revu:panel-focus',target),
  close:panel=>ipcRenderer.invoke('revu:panel-close',panel),
  control:(panel,action)=>ipcRenderer.invoke('revu:panel-control',panel,action),
  onRequestMerge:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,panel:PanelWindow)=>listener(panel);
    ipcRenderer.on('revu:panel-merge-request',receive);
    return ()=>ipcRenderer.removeListener('revu:panel-merge-request',receive);
  },
  onMaximized:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,panel:PanelWindow,maximized:boolean)=>listener(panel,maximized);
    ipcRenderer.on('revu:panel-maximized',receive);
    return ()=>ipcRenderer.removeListener('revu:panel-maximized',receive);
  },
};

contextBridge.exposeInMainWorld('revu',{
  github,
  panels,
  git,
  invoke:(body:Record<string,unknown>)=>ipcRenderer.invoke('revu:invoke',body),
  copyText:(text:string)=>ipcRenderer.invoke('revu:copy-text',text) as Promise<boolean>,
  chooseChatFiles:(projectId:string,options?:import('../shared/types').ChatFilePickerOptions)=>ipcRenderer.invoke('revu:choose-chat-files',projectId,options) as Promise<string[]>,
  filePath:(file:File)=>webUtils.getPathForFile(file),
  saveChatImage:(mimeType:string,bytes:Uint8Array)=>ipcRenderer.invoke('revu:save-chat-image',mimeType,bytes) as Promise<string>,
  openExternal:(url:string)=>ipcRenderer.invoke('revu:open-external',url) as Promise<boolean>,
  closeToTray:(value?:boolean)=>ipcRenderer.invoke('revu:close-to-tray',value),
  windowControl:(action:'minimize'|'maximize'|'close'|'isMaximized')=>ipcRenderer.invoke('revu:window-control',action),
  setDirty:(dirty:boolean)=>ipcRenderer.send('revu:dirty-state',dirty),
  onMaximized:(listener:(maximized:boolean)=>void)=>{
    const receive=(_event:Electron.IpcRendererEvent,maximized:boolean)=>listener(maximized);
    ipcRenderer.on('revu:maximized',receive);
    return()=>ipcRenderer.removeListener('revu:maximized',receive);
  },
  onProjectChanged:(listener:(projectId:string,updated?:Project)=>void)=>{
    const receive=(_event:Electron.IpcRendererEvent,projectId:string,updated?:Project)=>listener(projectId,updated);
    ipcRenderer.on('revu:project-changed',receive);
    return()=>ipcRenderer.removeListener('revu:project-changed',receive);
  },
  agent:{
    getRuntimeCwd:(projectId:string)=>agentInvoke<string>({action:'getRuntimeCwd',projectId}),
    getExtensionRequests:()=>agentInvoke<PiExtensionPending[]>({action:'getExtensionRequests'}),
    respondExtensionUI:(projectId:string,sessionId:string,requestId:string,reply:PiExtensionReply)=>agentInvoke<void>({action:'respondExtensionUI',projectId,sessionId,requestId,reply}),
    chooseBashPath:()=>agentInvoke<string|null>({action:'chooseBashPath'}),
    getRuntimeInfo:()=>agentInvoke<PiRuntimeInfo>({action:'getRuntimeInfo'}),
    setRuntime:(config:PiRuntimeConfig)=>agentInvoke<PiRuntimeChange>({action:'setRuntime',config}),
    respondSessionCwd:(requestId:string,accept:boolean)=>agentInvoke<void>({action:'respondSessionCwd',requestId,accept}),
    getCommands:(projectId:string,sessionId?:string)=>agentInvoke<PiSlashCommand[]>({action:'getCommands',projectId,sessionId}),
    getProjectTrust:(projectId:string,sessionId?:string)=>agentInvoke<PiProjectTrust>({action:'getProjectTrust',projectId,sessionId}),
    saveProjectTrust:(projectId:string,choice:PiTrustChoice,sessionId?:string)=>agentInvoke<PiTrustSaveResponse>({action:'saveProjectTrust',projectId,choice,sessionId}),
    respondProjectTrust:(requestId:string,choice:PiTrustChoice|null)=>agentInvoke<void>({action:'respondProjectTrust',requestId,choice}),
    reloadResources:(projectId:string,sessionId:string)=>agentInvoke<PiSessionSnapshot>({action:'reloadResources',projectId,sessionId}),
    listSessions:(projectId:string,scope:PiSessionScope='current')=>agentInvoke<PiSessionCatalog>({action:'listSessions',projectId,scope}),
    searchSessions:(projectId:string,query:string,sort:PiSessionSort,scope:PiSessionScope='current')=>agentInvoke<PiSessionSearchResult[]>({action:'searchSessions',projectId,query,sort,scope}),
    openSession:(projectId:string,sessionId:string)=>agentInvoke<PiSessionSnapshot>({action:'openSession',projectId,sessionId}),
    readSessionHistory:(projectId:string,sessionId:string,scope:PiSessionScope='current')=>agentInvoke<PiSessionHistoryResponse|null>({action:'readSessionHistory',projectId,sessionId,scope}),
    prepareSession:(projectId:string,sessionId:string,background=true)=>agentInvoke<void|'needs-input'>({action:'prepareSession',projectId,sessionId,background}),
    getSessionSnapshot:(projectId:string,sessionId:string)=>agentInvoke<PiSessionSnapshot>({action:'getSessionSnapshot',projectId,sessionId}),
    leaveSession:(sessionId:string)=>agentInvoke<void>({action:'leaveSession',sessionId}),
    retainSessionTabs:(sessionIds:string[])=>agentInvoke<void>({action:'retainSessionTabs',sessionIds}),
    openDiscoveredSession:(projectId:string,sessionId:string)=>agentInvoke<PiDiscoveredSessionResponse>({action:'openDiscoveredSession',projectId,sessionId}),
    newSession:(projectId:string)=>agentInvoke<PiSessionSnapshot>({action:'newSession',projectId}),
    latestSession:(projectId:string,prepare=true)=>agentInvoke<{id:string;ready:boolean}|null>({action:'latestSession',projectId,prepare}),
    prepareNew:(projectId:string)=>agentInvoke<PiModelSummary|undefined>({action:'prepareNew',projectId}),
    abandonNew:(projectId:string)=>agentInvoke<void>({action:'abandonNew',projectId}),
    getSessionInfo:(projectId:string,sessionId:string)=>agentInvoke<PiSessionInfo>({action:'getSessionInfo',projectId,sessionId}),
    chooseSessionFolder:(projectId:string)=>agentInvoke<PiSessionFolderResult|null>({action:'chooseSessionFolder',projectId}),
    getEntries:(projectId:string,sessionId:string,sinceEntryId?:string)=>agentInvoke<PiEntriesResponse>({action:'getEntries',projectId,sessionId,sinceEntryId}),
    getSessionTree:(projectId:string,sessionId:string)=>agentInvoke<PiSessionTreeResponse>({action:'getSessionTree',projectId,sessionId}),
    navigateSessionTree:(projectId:string,sessionId:string,entryId:string,summarize:boolean,customInstructions?:string,quick?:PiQuickNavigation)=>
      agentInvoke<PiTreeNavigationResponse>({action:'navigateSessionTree',projectId,sessionId,entryId,summarize,customInstructions,quick}),
    abortSessionTreeNavigation:(projectId:string,sessionId:string)=>agentInvoke<void>({action:'abortSessionTreeNavigation',projectId,sessionId}),
    setSessionEntryLabel:(projectId:string,sessionId:string,entryId:string,label?:string)=>
      agentInvoke<PiSessionTreeResponse>({action:'setSessionEntryLabel',projectId,sessionId,entryId,label}),
    forkSession:(projectId:string,sessionId:string,entryId:string)=>agentInvoke<PiForkResponse>({action:'forkSession',projectId,sessionId,entryId}),
    cloneSession:(projectId:string,sessionId:string)=>agentInvoke<PiSessionSnapshot>({action:'cloneSession',projectId,sessionId}),
    releaseSession:(projectId:string,sessionId:string)=>agentInvoke<void>({action:'releaseSession',projectId,sessionId}),
    exportHtml:(projectId:string,sessionId:string)=>agentInvoke<string|null>({action:'exportHtml',projectId,sessionId}),
    renameSession:(projectId:string,sessionId:string,name:string,scope:PiSessionScope='current')=>agentInvoke<void>({action:'renameSession',projectId,sessionId,name,scope}),
    deleteSession:(projectId:string,sessionId:string,scope:PiSessionScope='current')=>agentInvoke<void>({action:'deleteSession',projectId,sessionId,scope}),
    prompt:(projectId:string,sessionId:string,text:string)=>agentInvoke<void>({action:'prompt',projectId,sessionId,text}),
    steer:(projectId:string,sessionId:string,text:string)=>agentInvoke<void>({action:'steer',projectId,sessionId,text}),
    followUp:(projectId:string,sessionId:string,text:string)=>agentInvoke<void>({action:'followUp',projectId,sessionId,text}),
    clearQueue:(projectId:string,sessionId:string)=>agentInvoke<PiQueueState>({action:'clearQueue',projectId,sessionId}),
    withdrawInput:(projectId:string,sessionId:string,kind:keyof PiQueueState,index:number,wire:string)=>agentInvoke<void>({action:'withdrawInput',projectId,sessionId,kind,index,wire}),
    setRetainedQueue:(projectId:string,sessionId:string,queue:PiQueueState)=>agentInvoke<PiQueueState>({action:'setRetainedQueue',projectId,sessionId,queue}),
    stop:(projectId:string,sessionId:string)=>agentInvoke<void>({action:'stop',projectId,sessionId}),
    bash:(projectId:string,sessionId:string,command:string,excludeFromContext:boolean)=>
      agentInvoke<PiDirectBashState>({action:'bash',projectId,sessionId,command,excludeFromContext}),
    abortBash:(projectId:string,sessionId:string)=>agentInvoke<void>({action:'abortBash',projectId,sessionId}),
    abortRetry:(projectId:string,sessionId:string)=>agentInvoke<void>({action:'abortRetry',projectId,sessionId}),
    compact:(projectId:string,sessionId:string,customInstructions?:string)=>agentInvoke<PiCompactionResponse>({action:'compact',projectId,sessionId,customInstructions}),
    getContextProjection:(projectId:string,sessionId:string)=>agentInvoke<PiContextProjection>({action:'getContextProjection',projectId,sessionId}),
    setAutoCompaction:(projectId:string,sessionId:string,enabled:boolean)=>
      agentInvoke<PiSessionSnapshot>({action:'setAutoCompaction',projectId,sessionId,enabled}),
    listProviders:(method:PiAuthMethod)=>agentInvoke<PiProviderStatus[]>({action:'listProviders',method}),
    customProviders:(step:CustomAction)=>agentInvoke<CustomCatalog>({action:'customProviders',step}),
    fetchProviderModels:(provider:CustomProvider)=>agentInvoke<string[]>({action:'fetchProviderModels',provider}),
    providerDetails:(providerId:string,method:PiAuthMethod)=>agentInvoke<PiProviderDetail[]>({action:'providerDetails',providerId,method}),
    providerForm:(providerId:string,step:PiProviderAction)=>agentInvoke<PiProviderField[]>({action:'providerForm',providerId,step}),
    removeProvider:(providerId:string,method:PiAuthMethod)=>agentInvoke<void>({action:'removeProvider',providerId,method}),
    providerOAuth:(providerId:string,step:PiOAuthAction)=>agentInvoke<void>({action:'providerOAuth',providerId,step}),
    onProviderOAuth:(listener:(update:PiOAuthUpdate)=>void)=>{
      const receive=(_event:Electron.IpcRendererEvent,update:PiOAuthUpdate)=>listener(update);
      ipcRenderer.on('revu:provider-oauth',receive);
      return()=>ipcRenderer.removeListener('revu:provider-oauth',receive);
    },
    listModels:(projectId:string,sessionId?:string)=>agentInvoke<PiModelSummary[]>({action:'listModels',projectId,sessionId}),
    setModel:(projectId:string,sessionId:string,provider:string,modelId:string)=>
      agentInvoke<PiSessionSnapshot>({action:'setModel',projectId,sessionId,provider,modelId}),
    setThinkingLevel:(projectId:string,sessionId:string,level:PiThinkingLevel)=>
      agentInvoke<PiSessionSnapshot>({action:'setThinkingLevel',projectId,sessionId,level}),
    getModelDefaults:(projectId?:string)=>agentInvoke<PiModelDefaults>({action:'getModelDefaults',projectId}),
    setModelThinkingDefault:(projectId:string,sessionId:string|undefined,provider:string,modelId:string,level:PiThinkingLevel|null)=>
      agentInvoke<PiModelDefaults>({action:'setModelThinkingDefault',projectId,sessionId,provider,modelId,level}),
    saveModelDefaults:(provider:string,modelId:string,thinkingLevel:PiThinkingLevel)=>
      agentInvoke<void>({action:'saveModelDefaults',provider,modelId,thinkingLevel}),
    getCompactionConfiguration:(projectId?:string)=>agentInvoke<PiCompactionConfiguration>({action:'getCompactionConfiguration',projectId}),
    getPiChatSettings:(projectId?:string)=>agentInvoke<PiChatSettings>({action:'getPiChatSettings',projectId}),
    setPiChatSetting:(change:PiChatSettingChange)=>agentInvoke<PiChatSettings>({action:'setPiChatSetting',change}),
    saveCompactionConfiguration:(configuration:PiCompactionConfiguration)=>
      agentInvoke<void>({action:'saveCompactionConfiguration',configuration}),
    onEvent:(listener:(event:RevuPiEvent)=>void)=>{
      const receive=(_event:Electron.IpcRendererEvent,value:RevuPiEvent)=>listener(value);
      ipcRenderer.on('revu:agent-event',receive);
      return()=>ipcRenderer.removeListener('revu:agent-event',receive);
    },
  },
});
