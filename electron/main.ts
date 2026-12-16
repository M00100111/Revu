import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { diff } from '../server/git';
import { GitPageService, gitWorktree } from '../server/gitPage';
import { validateWorktreePath } from '../server/gitWorktrees';
import type { GitWorktreeAction } from '../shared/gitWorktrees';
import type { GitWorktreeCreateRequest } from '../shared/gitWorktreeCreate';
import { WorktreeProjects } from './worktreeProjects';
import { repositoryGraph } from '../server/gitGraph';
import type { GitGraphQuery } from '../shared/gitGraph';
import { commitChanges, commitFilePreview } from '../server/gitCommitPreview';
import type { GitCommitAction } from '../shared/gitCommitActions';
import { listStashes, stashFiles, stashDiff, stashFilePreview } from '../server/gitStash';
import type { GitStashAction } from '../shared/gitStash';
import type { GitIntegrationAction } from '../shared/gitIntegration';
import { branchesWithWorktrees } from '../server/gitBranches';
import type { GitBranchAction } from '../shared/gitBranches';
import type { GitPushRequest } from '../shared/gitPush';
import { basicCommits, repositoryStatus, stagedPreview } from '../server/gitStatus';
import { stageChunk, unstageChunk } from '../server/gitChunks';
import type { Chunk } from '../shared/types';
import type { GitStageChunkRequest, GitStatusAction } from '../shared/gitStatus';
import type { GitCommandSource, GitRepositoryConfig, GitWorktreeCreateResult } from '../shared/gitPage';
import { HttpError, Workspace } from '../server/workspace';
import {isCodeEncoding} from '../shared/codeSource';
import type { PiAgentRequest } from '../shared/piTypes';
import type { ChatFilePickerOptions } from '../shared/types';
import { PiManager } from './piManager';
import {attachSystemTray} from './systemTray';
import {attachPanelWindows,chatWindow} from './panelWindows';
import {attachGitHub} from './githubAuth';

let mainWindow:BrowserWindow|null=null;
let hasDirtyDrafts=false;
let closeApproved=false;
let quitRequested=false;
let confirmingClose=false;
let shutdownStarted=false;
const workspace=new Workspace((projectId,updated)=>mainWindow?.webContents.send('revu:project-changed',projectId,updated));
const gitPage=new GitPageService(join(app.getPath('userData'),'git-command-history.json'),
  record=>mainWindow?.webContents.send('revu:git-command',record));
let piManager:PiManager|null=null;

const openFoldersPath=()=>join(app.getPath('userData'),'open-folders.json');
const recentFoldersPath=()=>join(app.getPath('userData'),'recent-folders.json');
let recentFolders:string[]=[];
let historyWrite=Promise.resolve();
let windowShown=false;
let standbyEnabled=false;
function syncPiStandby(){
  const enabled=windowShown&&!shutdownStarted&&workspace.projects.size>0;
  if(enabled===standbyEnabled)return;
  standbyEnabled=enabled;piManager?.enableStandby(enabled);
}
async function rememberFolder(root:string){
  recentFolders=[root,...recentFolders.filter(path=>path.toLowerCase()!==root.toLowerCase())].slice(0,10);
  historyWrite=historyWrite.then(()=>writeFile(recentFoldersPath(),JSON.stringify(recentFolders),'utf8'))
    .catch(error=>console.warn('Failed to remember recent folders',error));
  await historyWrite;
}
async function persistOpenFolders(){
  syncPiStandby();
  try{
    const roots=[...workspace.projects.values()].map(project=>project.root);
    await writeFile(openFoldersPath(),JSON.stringify(roots),'utf8');
  }catch(error){console.warn('Failed to remember open folders',error);}
}
async function restoreOpenFolders(){
  let roots:unknown;
  try{roots=JSON.parse(await readFile(openFoldersPath(),'utf8'));}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('Failed to read open folders',error);
    return;
  }
  if(!Array.isArray(roots))return;
  for(const root of roots){
    if(typeof root!=='string')continue;
    try{await workspace.add(root);}
    catch(error){console.warn('Failed to restore folder',root,error);}
  }
  await persistOpenFolders();
}

async function invoke(body:Record<string,any>){
  if(body.action==='tabMenu'){
    const win=mainWindow;if(!win)return null;
    return new Promise<string|null>(resolve=>{
      const item=(id:string,label:string)=>({label,click:()=>resolve(id)});
      const menu=Menu.buildFromTemplate(body.scope==='file'
        ?[item('close','Close'),item('closeOthers','Close Others'),item('closeAll','Close All')]
        :[item('close','Close Tabs'),item('closeAll','Close All Tabs'),
          ...(body.scope==='project'?[{type:'separator' as const},item('folder','Close Folder')]:[])]);
      menu.popup({window:win,callback:()=>setImmediate(()=>resolve(null))});
    });
  }
  if(body.action==='recentFolders')return recentFolders;
  if(body.action==='openRecent'){
    if(!recentFolders.includes(body.root))throw new HttpError(400,'Folder is no longer in Recent Folders.');
    const existing=[...workspace.projects.values()].find(project=>project.root===body.root);
    const project=existing?workspace.public(existing):await workspace.add(body.root);
    await rememberFolder(project.root);await persistOpenFolders();return project;
  }
  if(body.action==='projects')return [...workspace.projects.values()].map(project=>workspace.public(project));
  if(body.action==='pick'){
    if(!mainWindow)return null;
    const result=await dialog.showOpenDialog(mainWindow,{title:'Open Folder',properties:['openDirectory','createDirectory']});
    if(result.canceled)return null;
    const project=await workspace.add(result.filePaths[0]);
    await rememberFolder(project.root);
    await persistOpenFolders();
    return project;
  }
  if(body.action==='removeProject'){
    await piManager?.closeProject(body.projectId);workspace.remove(body.projectId);await persistOpenFolders();return null;
  }
  const project=workspace.get(body.projectId);
  switch(body.action){
    case 'checkCitation':
    case 'checkExternalCitation':
    case 'revealExternalCitation':{
      const external=body.action!=='checkCitation';
      if(typeof body.path!=='string'||(external&&!isAbsolute(body.path)))throw new HttpError(400,'Invalid citation path.');
      const path=external?normalize(body.path):await workspace.path(project,body.path);
      const info=await stat(path);
      if(body.directory?!info.isDirectory():!info.isFile())throw new HttpError(404,'The cited file or folder no longer exists.');
      if(body.action==='revealExternalCitation'){
        if(info.isDirectory()){const error=await shell.openPath(path);if(error)throw new Error(error);}
        else shell.showItemInFolder(path);
      }
      return null;
    }
    case 'list':return workspace.list(project,body.path??'');
    case 'chatPaths':return workspace.paths(project);
    case 'chatDirectory':return workspace.chatDirectory(project,body.prefix??'',body.searchProject===true);
    case 'read':return workspace.read(project,body.path);
    case 'baseline':return {...await workspace.baseline(project,body.path),base:project.base};
    case 'indexBaseline':return workspace.indexBaseline(project,body.path);
    case 'codeSnapshot':
      if(typeof body.hash!=='string'||!/^[a-f0-9]{64}$/.test(body.hash))throw new HttpError(400,'Invalid content hash');
      if(body.revision!==undefined&&(typeof body.revision!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(body.revision)))throw new HttpError(400,'Invalid commit ID');
      if(body.encoding!==undefined&&!isCodeEncoding(body.encoding))throw new HttpError(400,'Invalid code reference encoding');
      return workspace.codeSnapshot(project,body.path,body.hash,body.revision,body.encoding);
    case 'status':return workspace.status(project);
    case 'refreshBase':
      project.base=project.repo?await workspace.head(project.repo):null;
      return workspace.public(project);
    case 'save':return workspace.save(project,body.path,body.expected,body.text,body.bom,body.exists);
    case 'mixedPreview':return workspace.mixedPreview(project,body.path,body.key);
    case 'diff':{
      const useIndex=body.indexHash!==undefined;
      if(!useIndex&&body.base!==project.base)throw new HttpError(409,'Review base changed');
      const base=useIndex?await workspace.indexBaseline(project,body.path):await workspace.baseline(project,body.path);
      if(useIndex&&base.hash!==body.indexHash)throw new HttpError(409,'Review index changed');
      if(base.unmerged && body.conflictEdits===true) {
        return {version:body.version,chunks:[],changes:await diff(body.previous,body.text)};
      }
      if(base.reason)throw new HttpError(409,base.reason);
      const [chunks,changes]=await Promise.all([diff(base.text,body.text),diff(body.previous,body.text)]);
      return {version:body.version,chunks,changes};
    }
    default:throw new HttpError(400,'Unknown action');
  }
}

ipcMain.handle('revu:invoke',async(_event,body)=>{
  try{return {ok:true,value:await invoke(body)};}
  catch(error){return {ok:false,status:error instanceof HttpError?error.status:500,
    error:error instanceof Error?error.message:String(error)};}
});

// The workspace already watches each open folder and its Git directory. A project
// opened below the worktree also needs to see edits in its sibling folders.
let gitWorktreeWatcher:FSWatcher|undefined;
let watchedGitProject='';
function watchGitWorktree(id:string){
  gitWorktreeWatcher?.close();
  gitWorktreeWatcher=undefined;
  watchedGitProject=id;
  if(!id)return;
  const project=workspace.get(id);
  if(!project.repo||project.root===project.repo)return;
  const projectPrefix=relative(project.repo,project.root)+sep;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const changed=()=>{
    if(timer)return;
    timer=setTimeout(()=>{
      timer=undefined;
      mainWindow?.webContents.send('revu:git-worktree-changed',id);
    },150);
  };
  const watcher=watch(project.repo,{recursive:true},(_event,name)=>{
    if(!name||!(name==='.git'||name.startsWith('.git'+sep)||name.startsWith(projectPrefix)))changed();
  });
  watcher.on('error',changed);
  watcher.on('close',()=>clearTimeout(timer));
  gitWorktreeWatcher=watcher;
}

async function chooseWorktreeDirectory(owner:BrowserWindow, root:string, initial:string, selectParent:boolean) {
  const selection=await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()??owner,{
    title:selectParent?'Select Parent Directory':'Select Worktree Directory',
    defaultPath:isAbsolute(initial)?dirname(initial):dirname(root),
    properties:['openDirectory'],
  });
  const selected=selection.filePaths[0];
  if(selection.canceled||!selected)return null;
  return selectParent?join(selected,basename(initial)):selected;
}

let worktreeManager:{id:string;projects:WorktreeProjects}|undefined;
ipcMain.handle('revu:git',async(event,action:string,projectId:string,first?:unknown,second?:unknown,third?:unknown)=>{
  try {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
      throw new Error('Invalid Git request.');
    if (action === 'watchGitWorktree') {
      watchGitWorktree(projectId);
      return {ok:true};
    }
    if (action === 'setHistoryLimit') {
      await gitPage.commands.setLimit(first as number);
      return {ok:true};
    }
    if(action==='beginWorktreeManager'){
      const root=await gitPage.repository(workspace.get(projectId).root);
      const main=(await gitPage.worktrees(root)).find(tree=>tree.main);
      if(!main)throw new Error('Cannot locate the main worktree.');
      const projects=new WorktreeProjects(main.path,root,gitPage,workspace,async id=>{
        await piManager?.closeProject(id);
        if(id===watchedGitProject)watchGitWorktree('');
        workspace.remove(id);
      },persistOpenFolders);
      worktreeManager={id:randomUUID(),projects};
      return {ok:true,value:worktreeManager.id};
    }
    if(action==='endWorktreeManager'){
      if(worktreeManager?.id===projectId)worktreeManager=undefined;
      return {ok:true};
    }
    if(worktreeManager && projectId===worktreeManager.id){
      const manager=worktreeManager.projects;
      switch(action){
        case 'worktrees':return {ok:true,value:await manager.list(typeof first==='string'?workspace.projects.get(first)?.repo??null:null)};
        case 'previewWorktreePrune':return {ok:true,value:await gitPage.previewWorktreePrune(manager.mainRoot,manager.historyRoot)};
        case 'worktreeAction':return {ok:true,value:await manager.execute(first as GitWorktreeAction)};
        case 'openWorktree':{
          const project=await manager.open(first as string);
          await rememberFolder(project.root);await persistOpenFolders();
          return {ok:true,value:project};
        }
        case 'validateWorktreePath':
        case 'chooseWorktreeDirectory':{
          if(first!=='move' && first!=='repair')throw new Error('Invalid worktree operation.');
          if(action==='validateWorktreePath')
            return {ok:true,value:await validateWorktreePath(manager.mainRoot,first,second as string,third as string)};
          return {ok:true,value:await chooseWorktreeDirectory(mainWindow,manager.mainRoot,typeof second==='string'?second:'',first==='move')};
        }
        default:throw new Error('Unknown worktree manager action.');
      }
    }
    const project = workspace.get(projectId);
    if (action === 'inspect' || action === 'initialize') {
      const root = action === 'inspect' ? await gitWorktree(project.root) : await gitPage.initialize(project.root);
      await workspace.syncRepository(project, root);
      if (action === 'initialize') event.sender.send('revu:github-config-changed', projectId);
      return {ok:true,value:{root}};
    }
    const root = await gitPage.repository(project.root);
    switch(action) {
      case 'chooseWorktreeDirectory':
        if(first!=='create' || typeof second!=='string')throw new Error('Invalid worktree picker request.');
        return {ok:true,value:await chooseWorktreeDirectory(mainWindow,root,second,true)};
      case 'validateWorktreeCreate':return {ok:true,value:await gitPage.validateWorktreeCreate(root,first as GitWorktreeCreateRequest)};
      case 'createWorktree':{
        if(typeof second!=='boolean')throw new Error('Invalid Open option.');
        const path=await gitPage.createWorktree(root,first as GitWorktreeCreateRequest);
        const result:GitWorktreeCreateResult={path};
        try {
          const existing=[...workspace.projects.values()].find(item=>relative(item.root,path)==='');
          if(existing)await workspace.syncRepository(existing,path);
          if(second){
            result.project=await workspace.add(path);
            await rememberFolder(result.project.root);
            await persistOpenFolders();
          }
        } catch(error) {
          result.openError=error instanceof Error?error.message:String(error);
        }
        return {ok:true,value:result};
      }
      case 'graph':return {ok:true,value:await repositoryGraph(root,first as GitGraphQuery)};
      case 'commitChanges':return {ok:true,value:await commitChanges(root,first as string,second as number)};
      case 'commitFilePreview':return {ok:true,value:await commitFilePreview(root,first as string,second as number,third as string)};
      case 'commitAction':return {ok:true,value:await gitPage.commitAction(root,first as GitCommitAction,second as string | undefined)};
      case 'integration':return {ok:true,value:await gitPage.integration(root,first as GitIntegrationAction,second as string | undefined)};
      case 'stashes':return {ok:true,value:await listStashes(root)};
      case 'stashFiles':return {ok:true,value:await stashFiles(root,first as string)};
      case 'stashDiff':return {ok:true,value:await stashDiff(root,first as string,second as string)};
      case 'stashFilePreview':return {ok:true,value:await stashFilePreview(root,first as string,second as string)};
      case 'stashAction':return {ok:true,value:await gitPage.stashAction(root,first as GitStashAction)};
      case 'branches':return {ok:true,value:await branchesWithWorktrees(root)};
      case 'openBranchWorktree':{
        if(typeof first!=='string'||typeof second!=='string'||typeof third!=='boolean')throw new Error('Invalid branch worktree.');
        const tree=(await gitPage.worktrees(root)).find(item=>item.branch===first && !item.current && relative(item.path,second)==='');
        if(!tree || !tree.accessible || tree.bare || tree.prunable)throw new Error('Worktree directory is unavailable: '+second);
        const existing=[...workspace.projects.values()].find(item=>relative(item.root,tree.path)==='');
        if(third && !existing)return {ok:true,value:null};
        const opened=existing?workspace.public(existing):await workspace.add(tree.path);
        await rememberFolder(opened.root);await persistOpenFolders();
        return {ok:true,value:opened};
      }
      case 'branchAction':return {ok:true,value:await gitPage.branchAction(root,first as GitBranchAction)};
      case 'pushBranches':return {ok:true,value:await gitPage.pushBranches(root,first as GitPushRequest[],second as string | undefined)};
      case 'status':return {ok:true,value:await repositoryStatus(root)};
      case 'statusAction':return {ok:true,value:await gitPage.statusAction(root,first as GitStatusAction)};
      case 'commits':return {ok:true,value:await basicCommits(root,first as number | undefined)};
      case 'stagedPreview':return {ok:true,value:await stagedPreview(root,first as string)};
      case 'stageChunk':return {ok:true,value:await gitPage.changeChunk(root,()=>stageChunk(workspace,project,root,first as string,second as GitStageChunkRequest))};
      case 'unstageChunk':return {ok:true,value:await gitPage.changeChunk(root,()=>unstageChunk(root,first as string,second as string,third as Chunk))};
      case 'navigationProject': {
        const owner=await workspace.add(root);
        await persistOpenFolders();
        return {ok:true,value:owner};
      }
      case 'getConfig':return {ok:true,value:await gitPage.config(root)};
      case 'saveConfig': {
        const config = await gitPage.saveConfig(root,first as GitRepositoryConfig,second as GitRepositoryConfig);
        event.sender.send('revu:github-config-changed', projectId);
        return {ok:true,value:config};
      }
      case 'fetch':return {ok:true,value:await gitPage.fetch(root,first as GitCommandSource,second as string | undefined)};
      case 'history':return {ok:true,value:await gitPage.commands.list(root)};
      case 'latestManual':return {ok:true,value:await gitPage.commands.latestManual(root)};
      default:throw new Error('Unknown Git action.');
    }
  }catch(error){return {ok:false,error:error instanceof Error?error.message:String(error)};}
});

async function invokeAgent(body:PiAgentRequest,sourceWindow?:BrowserWindow|null){
  if(!piManager)throw new Error('Pi Agent is not ready.');
  switch(body.action){
    case 'getRuntimeCwd':return piManager.getRuntimeCwd(body.projectId);
    case 'getExtensionRequests':return piManager.getExtensionRequests();
    case 'respondExtensionUI':return piManager.respondExtensionUI(body.projectId,body.sessionId,body.requestId,body.reply);
    case 'chooseBashPath':{
      const owner=sourceWindow??mainWindow;if(!owner)throw new Error('The application window is unavailable.');
      const result=await dialog.showOpenDialog(owner,{title:'Choose Bash executable',properties:['openFile'],filters:[{name:'Executables',extensions:['exe']}]});
      return result.canceled?null:result.filePaths[0]??null;
    }
    case 'getRuntimeInfo':return piManager.getRuntimeInfo();
    case 'setRuntime':return piManager.setRuntime(body.config);
    case 'respondSessionCwd':return piManager.respondSessionCwd(body.requestId,body.accept);
    case 'getCommands':return piManager.getCommands(body.projectId,body.sessionId);
    case 'getProjectTrust':return piManager.getProjectTrust(body.projectId,body.sessionId);
    case 'saveProjectTrust':return piManager.saveProjectTrust(body.projectId,body.choice,body.sessionId);
    case 'respondProjectTrust':return piManager.respondProjectTrust(body.requestId,body.choice);
    case 'reloadResources':return piManager.reloadResources(body.projectId,body.sessionId);
    case 'listSessions':return piManager.listSessions(body.projectId,body.scope);
    case 'searchSessions':return piManager.searchSessions(body.projectId,body.query,body.sort,body.scope);
    case 'openSession':return piManager.openSession(body.projectId,body.sessionId);
    case 'prepareSession':return piManager.prepareSession(body.projectId,body.sessionId,body.background);
    case 'getSessionSnapshot':return piManager.getSessionSnapshot(body.projectId,body.sessionId);
    case 'leaveSession':return piManager.leaveSession(body.sessionId);
    case 'retainSessionTabs':return piManager.retainSessionTabs(body.sessionIds);
    case 'readSessionHistory':
    case 'openDiscoveredSession':{
      if(body.action==='readSessionHistory'&&body.scope!=='all'){
        const history=await piManager.readSessionHistory(body.projectId,body.sessionId);
        return history&&{project:workspace.public(workspace.get(body.projectId)),...history};
      }
      const session=await piManager.discoveredSession(body.projectId,body.sessionId);
      const project=await workspace.add(session.cwd);await rememberFolder(project.root);await persistOpenFolders();
      if(body.action==='readSessionHistory'){
        const history=await piManager.readSessionHistory(project.id,session.id,{path:session.path,cwd:session.savedCwd});
        return history&&{project,...history};
      }
      return {project,snapshot:await piManager.openSessionFile(project.id,session.id,session.path)};
    }
    case 'newSession':return piManager.newSession(body.projectId);
    case 'latestSession':return piManager.latestSession(body.projectId,body.prepare);
    case 'prepareNew':return piManager.preparedDraftModel(body.projectId);
    case 'abandonNew':return piManager.abandonNew(body.projectId);
    case 'getSessionInfo':return piManager.getSessionInfo(body.projectId,body.sessionId);
    case 'chooseSessionFolder':{
      const options:OpenDialogOptions={title:'Select Session Folder',defaultPath:await piManager.getSessionDirectory(body.projectId),
        properties:['openDirectory','createDirectory']};
      const owner=chatWindow()??sourceWindow??mainWindow;
      const selected=owner?await dialog.showOpenDialog(owner,options):await dialog.showOpenDialog(options);
      if(selected.canceled||!selected.filePaths[0])return null;
      const confirmation={type:'question' as const,title:'Session Folder',message:'Copy existing sessions to the new folder?',
        detail:'Existing session files will remain in their current location.',buttons:['Cancel',"Don't Copy",'Copy'],cancelId:0,defaultId:2};
      const confirmationOwner=chatWindow()??sourceWindow??mainWindow;
      const choice=confirmationOwner?await dialog.showMessageBox(confirmationOwner,confirmation):await dialog.showMessageBox(confirmation);
      if(choice.response===0)return null;
      return piManager.setSessionFolder(body.projectId,selected.filePaths[0],choice.response===2);
    }
    case 'getEntries':return piManager.getEntries(body.projectId,body.sessionId,body.sinceEntryId);
    case 'getSessionTree':return piManager.getSessionTree(body.projectId,body.sessionId);
    case 'navigateSessionTree':return piManager.navigateSessionTree(body.projectId,body.sessionId,body.entryId,body.summarize,body.customInstructions,body.quick);
    case 'abortSessionTreeNavigation':return piManager.abortSessionTreeNavigation(body.projectId,body.sessionId);
    case 'setSessionEntryLabel':return piManager.setSessionEntryLabel(body.projectId,body.sessionId,body.entryId,body.label);
    case 'forkSession':return piManager.forkSession(body.projectId,body.sessionId,body.entryId);
    case 'cloneSession':return piManager.cloneSession(body.projectId,body.sessionId);
    case 'releaseSession':return piManager.releaseSession(body.projectId,body.sessionId);
    case 'exportHtml':{
      const name=await piManager.sessionName(body.projectId,body.sessionId);
      const fileName=(name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').slice(0,100)||'Conversation')+'.html';
      const options:SaveDialogOptions={
        title:'Export Conversation',defaultPath:join(workspace.get(body.projectId).root,fileName),
        filters:[{name:'HTML',extensions:['html']}],properties:['showOverwriteConfirmation'],
      };
      const owner=chatWindow()??sourceWindow??mainWindow;const result=owner?await dialog.showSaveDialog(owner,options):await dialog.showSaveDialog(options);
      if(result.canceled||!result.filePath)return null;
      return piManager.exportHtml(body.projectId,body.sessionId,result.filePath);
    }
    case 'renameSession':return piManager.renameSession(body.projectId,body.sessionId,body.name,body.scope);
    case 'deleteSession':return piManager.deleteSession(body.projectId,body.sessionId,body.scope);
    case 'closeProject':return piManager.closeProject(body.projectId);
    case 'prompt':return piManager.prompt(body.projectId,body.sessionId,body.text);
    case 'steer':return piManager.steer(body.projectId,body.sessionId,body.text);
    case 'followUp':return piManager.followUp(body.projectId,body.sessionId,body.text);
    case 'clearQueue':return piManager.clearQueue(body.projectId,body.sessionId);
    case 'withdrawInput':return piManager.withdrawInput(body.projectId,body.sessionId,body.kind,body.index,body.wire);
    case 'setRetainedQueue':return piManager.setRetainedQueue(body.projectId,body.sessionId,body.queue);
    case 'stop':return piManager.stop(body.projectId,body.sessionId);
    case 'bash':return piManager.bash(body.projectId,body.sessionId,body.command,body.excludeFromContext);
    case 'abortBash':return piManager.abortBash(body.projectId,body.sessionId);
    case 'abortRetry':return piManager.abortRetry(body.projectId,body.sessionId);
    case 'compact':return piManager.compact(body.projectId,body.sessionId,body.customInstructions);
    case 'getContextProjection':return piManager.getContextProjection(body.projectId,body.sessionId);
    case 'setAutoCompaction':return piManager.setAutoCompaction(body.projectId,body.sessionId,body.enabled);
    case 'listProviders':return piManager.listProviders(body.method);
    case 'customProviders':return piManager.customProviders(body.step);
    case 'fetchProviderModels':return piManager.fetchProviderModels(body.provider);
    case 'providerDetails':return piManager.providerDetails(body.providerId,body.method);
    case 'providerForm':return piManager.providerForm(body.providerId,body.step);
    case 'removeProvider':return piManager.removeProvider(body.providerId,body.method);
    case 'providerOAuth':{
      const sender=sourceWindow?.webContents;
      if(!sender||sender.isDestroyed())throw new Error('The sign-in window is unavailable.');
      const {providerId,step}=body;
      const cancel=()=>{void piManager?.providerOAuth(providerId,{type:'cancel',id:step.id},()=>{}).catch(()=>{});};
      if(step.type==='start'){
        sender.once('destroyed',cancel);
        sender.once('did-start-loading',cancel);
      }
      try{
        await piManager.providerOAuth(providerId,step,update=>{
          if(!sender.isDestroyed())sender.send('revu:provider-oauth',update);
        });
      }finally{
        sender.removeListener('destroyed',cancel);
        sender.removeListener('did-start-loading',cancel);
      }
      return;
    }
    case 'listModels':return piManager.listModels(body.projectId,body.sessionId);
    case 'setModel':return piManager.setModel(body.projectId,body.sessionId,body.provider,body.modelId);
    case 'setThinkingLevel':return piManager.setThinkingLevel(body.projectId,body.sessionId,body.level);
    case 'getModelDefaults':return piManager.getModelDefaults(body.projectId);
    case 'setModelThinkingDefault':return piManager.setModelThinkingDefault(body.projectId,body.sessionId,body.provider,body.modelId,body.level);
    case 'saveModelDefaults':return piManager.saveModelDefaults(body.provider,body.modelId,body.thinkingLevel);
    case 'getCompactionConfiguration':return piManager.getCompactionConfiguration(body.projectId);
    case 'getPiChatSettings':return piManager.getPiChatSettings(body.projectId);
    case 'setPiChatSetting':return piManager.setPiChatSetting(body.change);
    case 'saveCompactionConfiguration':return piManager.saveCompactionConfiguration(body.configuration);
  }
}

ipcMain.handle('revu:agent',async(event,body:PiAgentRequest)=>{
  try{return {ok:true,value:await invokeAgent(body,BrowserWindow.fromWebContents(event.sender))};}
  catch(error){return {ok:false,status:500,error:error instanceof Error?error.message:String(error)};}
});

ipcMain.handle('revu:open-external',async(_event,value:unknown)=>{
  if(typeof value!=='string')return false;
  try{
    const url=new URL(value);if(!['http:','https:','mailto:'].includes(url.protocol))return false;
    await shell.openExternal(url.toString());return true;
  }catch{return false;}
});
ipcMain.handle('revu:copy-text',async(_event,value:unknown)=>{
  if(typeof value!=='string')return false;
  try{await clipboard.writeText(value);return true;}catch{return false;}
});
ipcMain.handle('revu:choose-chat-files',async(event,projectId:unknown,picker?:ChatFilePickerOptions)=>{
  if(typeof projectId!=='string')return [];
  const project=workspace.get(projectId);
  const options:OpenDialogOptions={title:'Choose Files',defaultPath:project.root,properties:['openFile','multiSelections']};
  if(picker&&'startDirectory' in picker){
    if(typeof picker.startDirectory!=='string'||!isAbsolute(picker.startDirectory)||!(await stat(picker.startDirectory)).isDirectory())throw new Error('Folder is unavailable.');
    options.defaultPath=normalize(picker.startDirectory);
  }else if(picker){
    if(typeof picker.path!=='string'||!isAbsolute(picker.path))throw new Error('Invalid replacement path.');
    options.title=picker.directory?'Replace Folder Reference':'Replace File Reference';
    options.defaultPath=dirname(normalize(picker.path));
    options.properties=[picker.directory?'openDirectory':'openFile'];
  }
  const owner=chatWindow()??BrowserWindow.fromWebContents(event.sender)??mainWindow;
  const result=owner?await dialog.showOpenDialog(owner,options):await dialog.showOpenDialog(options);
  return result.canceled?[]:result.filePaths;
});
ipcMain.handle('revu:save-chat-image',async(_event,mimeType:unknown,bytes:unknown)=>{
  if(typeof mimeType!=='string'||!(bytes instanceof Uint8Array))throw new Error('Invalid clipboard image.');
  const extensions:Record<string,string>={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp','image/bmp':'bmp'};
  const extension=extensions[mimeType];if(!extension)throw new Error('Unsupported clipboard image format.');
  const directory=join(app.getPath('temp'),'revu-chat');await mkdir(directory,{recursive:true});
  const path=join(directory,`clipboard-${randomUUID()}.${extension}`);await writeFile(path,bytes);return path;
});

ipcMain.handle('revu:window-control',(event,action:'minimize'|'maximize'|'close'|'isMaximized')=>{
  const window=BrowserWindow.fromWebContents(event.sender);
  if(!window)return false;
  if(action==='minimize')window.minimize();
  if(action==='maximize')window.isMaximized()?window.unmaximize():window.maximize();
  if(action==='close')window.close();
  return window.isMaximized();
});

ipcMain.on('revu:dirty-state',(event,dirty:boolean)=>{
  if(mainWindow?.webContents===event.sender)hasDirtyDrafts=!!dirty;
});

function createWindow(){
  hasDirtyDrafts=false;closeApproved=false;confirmingClose=false;
  const icon=join(app.isPackaged?process.resourcesPath:app.getAppPath(),'logo','revu.ico');
  mainWindow=new BrowserWindow({
    icon,
    width:1280,height:800,minWidth:720,minHeight:500,show:false,backgroundColor:'#ffffff',
    frame:false,
    webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false},
  });
  const systemTray=attachSystemTray(mainWindow,icon);
  const closePanelWindows=attachPanelWindows(mainWindow,icon,systemTray.deferFocus);
  attachGitHub(mainWindow, gitPage, id => workspace.get(id).root);
  mainWindow.webContents.on('before-input-event',(event,input)=>{
    if(input.type==='keyDown'&&input.key==='F12'){event.preventDefault();mainWindow?.webContents.toggleDevTools();}
  });
  const maximized=()=>mainWindow?.webContents.send('revu:maximized',mainWindow.isMaximized());
  mainWindow.on('maximize',maximized);mainWindow.on('unmaximize',maximized);
  mainWindow.on('close',event=>{
    if(!quitRequested&&!closeApproved&&systemTray.hide()){event.preventDefault();return;}
    if(closeApproved||!hasDirtyDrafts){closePanelWindows();return;}
    event.preventDefault();
    if(confirmingClose||!mainWindow)return;
    confirmingClose=true;
    systemTray.restoreIfHidden();
    void dialog.showMessageBox(mainWindow,{
      type:'warning',title:'Unsaved Changes',message:'There are unsaved files.',
      detail:'Discard the unsaved changes and close Revu?',
      buttons:['Cancel','Discard and Close'],defaultId:0,cancelId:0,noLink:true,
    }).then(result=>{
      confirmingClose=false;
      if(result.response!==1||!mainWindow){quitRequested=false;return;}
      closeApproved=true;mainWindow.close();
    });
  });
  mainWindow.on('closed',()=>{mainWindow=null;windowShown=false;syncPiStandby();});
  const devUrl=process.env.REVU_DEV_URL;
  const loading=devUrl?mainWindow.loadURL(devUrl):mainWindow.loadFile(join(__dirname,'../dist/index.html'));
  void loading.then(()=>{
    mainWindow?.show();
    windowShown=true;syncPiStandby();
  });
}

app.whenReady().then(async()=>{
  app.setAppUserModelId('com.revu.editor');
  Menu.setApplicationMenu(null);
  piManager=new PiManager({
    resolveProject:projectId=>{
      const project=workspace.get(projectId);return {id:project.id,root:project.root};
    },
    emit:event=>mainWindow?.webContents.send('revu:agent-event',event),
  });
  await piManager.initialize();
  await restoreOpenFolders();
  try{
    const saved:unknown=JSON.parse(await readFile(recentFoldersPath(),'utf8'));
    if(Array.isArray(saved))recentFolders=saved.filter((path):path is string=>typeof path==='string').slice(0,10);
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('Failed to read recent folders',error);}
  if(!recentFolders.length){
    for(const project of workspace.projects.values())await rememberFolder(project.root);
  }
  createWindow();
  app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow();});
});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',event=>{
  if(shutdownStarted)return;
  if(mainWindow){event.preventDefault();quitRequested=true;mainWindow.close();return;}
  event.preventDefault();shutdownStarted=true;
  piManager?.enableStandby(false);piManager?.abandonNew();
  const stopping=piManager?.dispose()??Promise.resolve();
  void stopping.catch(error=>console.warn('Failed to stop Pi Agent',error)).finally(()=>{
    watchGitWorktree('');workspace.dispose();app.quit();
  });
});
