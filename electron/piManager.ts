import { app, safeStorage, shell } from 'electron';
import { IdleRuntimeTimers } from './idleRuntimeTimers';
import {PiStandby,spawnStandby} from './piStandby';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  PiRuntimeConfig,PiRuntimeInfo,PiRuntimeChange,PiProjectTrust,PiSlashCommand,PiTrustChoice,PiTrustSaveResponse,PiChatSettings,PiChatSettingChange,
  PiCompactionConfiguration,PiCompactionResponse,PiContextProjection,PiDirectBashState,PiEntriesResponse,PiForkResponse,PiModelDefaults,PiModelSummary,PiProviderStatus,
  PiQueueState,PiRuntimeStatus,PiSessionCatalog,PiSessionInfo,PiSessionScope,PiSessionSearchResult,PiSessionSnapshot,PiSessionSort,
  PiSessionSummary,PiSessionTreeResponse,PiThinkingLevel,PiTreeNavigationResponse,PiUsageStats,RevuPiEvent,
} from '../shared/piTypes';
import { calculatePiCacheHitPercent, piSessionActivity, derivedPiSessionName, isReservedPiSessionName, piSessionProjectKey } from '../shared/piSession';
import { searchPiSessions } from '../shared/piSessionSearch';
import { acceptPiQueueHead, cleanPiQueue, emptyPiQueue, mergePiQueues } from '../shared/piQueue';
import { parsePiCommand, PI_BUILTIN_COMMANDS, piQueueWarning } from '../shared/piCommands';
import { directoryExists,replaceSessionCwd,runtimeInfo,runtimeLaunch,sessionCwd,wslPath } from './piRuntime';
import {extensionRequest,PiExtensionUI} from '../shared/piExtensionUI';
import type {PiExtensionReply,PiExtensionPending} from '../shared/piTypes';
import { copyPiSessions, nativePiSessionDir, nativePiSessionsDir, piSessionHostPath, piSessionProjectAvailable } from './piSessionStorage';

type PiModule=typeof import('@earendil-works/pi-coding-agent');
import {inputText,unpackInput,type CiteInput} from '../shared/citations';
type NativeRpcClient=InstanceType<PiModule['RpcClient']>;
type RpcClient=Omit<NativeRpcClient,'bash'>&{
  revuInput:(type:'prompt'|'steer'|'follow_up',input:CiteInput,wire:string)=>Promise<string>;
  withdrawInput:(kind:keyof PiQueueState,index:number,wire:string)=>Promise<boolean>;
  bash:(command:string,excludeFromContext?:boolean)=>Promise<{output:string;exitCode:number|null;cancelled:boolean;truncated:boolean;fullOutputPath?:string}>;
  navigateTree:(entryId:string,options:{summarize:boolean;customInstructions?:string})=>Promise<{editorText?:string;cancelled:boolean;aborted?:boolean;summaryEntry?:unknown}>;
  setEntryLabel:(entryId:string,label?:string)=>Promise<void>;
  abortBranchSummary:()=>Promise<void>;
  getCacheWarmingInfo:()=>Promise<{mode:string;status?:CacheWarmingStatus;cacheWaste:CacheWaste}>;
  getContextProjection:()=>Promise<PiContextProjection>;
  reloadSettings:()=>Promise<void>;
  reloadResources:()=>Promise<void>;
  respondExtensionUI:(response:{id:string}&PiExtensionReply)=>Promise<void>;
};
interface PiTrustModule {
  ProjectTrustStore:new(agentDir:string)=>{getEntry:(cwd:string)=>{path:string;decision:boolean}|null;setMany:(updates:{path:string;decision:boolean|null}[])=>void};
  getProjectTrustOptions:(cwd:string)=>{trusted:boolean;updates:{path:string;decision:boolean|null}[];savedPath:string}[];
  hasTrustRequiringProjectResources:(cwd:string)=>boolean;
}
interface CompactionSettingsManager {
  getCompactionConfiguration:()=>PiCompactionConfiguration;
  setCompactionConfiguration:(configuration:PiCompactionConfiguration)=>void;
  flush:()=>Promise<void>;
  drainErrors:()=>Array<{error:Error}>;
}
interface CacheWarmingDecision {phase:'streaming'|'idle';warmCost:number;missCost:number;continuationProbability:number;expectedSavings:number;economicsAvailable:boolean;action:'warm'|'stop'}
interface CacheWarmingStatus {state:'inactive'|'scheduled'|'refreshing';reason?:string;nextWarmAt?:number;decision?:CacheWarmingDecision;extensionOverride?:boolean}
interface CacheWaste {missedTokens:number;missedCost:number;missCount:number}
type JsonEvent=Parameters<Parameters<RpcClient['onEvent']>[0]>[0];

interface ProviderDefinition {id:string;name:string;env:string}
const PROVIDERS:ProviderDefinition[]=[
  {id:'anthropic',name:'Anthropic',env:'ANTHROPIC_API_KEY'},
  {id:'openai',name:'OpenAI',env:'OPENAI_API_KEY'},
  {id:'google',name:'Google Gemini',env:'GEMINI_API_KEY'},
  {id:'openrouter',name:'OpenRouter',env:'OPENROUTER_API_KEY'},
  {id:'deepseek',name:'DeepSeek',env:'DEEPSEEK_API_KEY'},
  {id:'xai',name:'xAI',env:'XAI_API_KEY'},
  {id:'groq',name:'Groq',env:'GROQ_API_KEY'},
  {id:'mistral',name:'Mistral',env:'MISTRAL_API_KEY'},
  {id:'cerebras',name:'Cerebras',env:'CEREBRAS_API_KEY'},
  {id:'nvidia',name:'NVIDIA NIM',env:'NVIDIA_API_KEY'},
  {id:'zai',name:'ZAI',env:'ZAI_API_KEY'},
  {id:'moonshotai',name:'Moonshot AI',env:'MOONSHOT_API_KEY'},
];

interface RuntimeHandle {
  sessionId:string;
  projectId:string;
  cwd:string;
  runtimeCwd:string;
  ui:PiExtensionUI;
  client:RpcClient;
  status:PiRuntimeStatus;
  sessionPath?:string;
  firstLiveInput?:{text:string;time:number};
  lastInputAt?:number;
  error?:string;
  isCompacting?:boolean;
  closedTab?:boolean;
  queue:PiQueueState;
  bash?:PiDirectBashState;
  unsubscribe:()=>void;
  usageRefresh?:Promise<void>;
  usageRefreshPending?:boolean;
}

interface TreeOperation {cancelled:boolean;requireIdle?:boolean;abort?:()=>Promise<void>}
interface HistoryFile {path:string;cwd:string}

function parseStoredSession(pi:PiModule,text:string){
  const records=pi.parseSessionEntries(text);
  const header=records[0];if(header?.type!=='session')return;
  const stableEntryIds=(header.version??1)>=2;
  // A persisted SessionManager can write migrations to disk even when opened only for reading.
  const session=pi.SessionManager.inMemory(piSessionHostPath(header.cwd||''),undefined,records);
  return {header,stableEntryIds,session};
}

async function matchesHistoryFile(file:HistoryFile,sessionId:string){
  const input=createReadStream(file.path,{encoding:'utf8'});
  const lines=createInterface({input,crlfDelay:Infinity});
  try{
    for await(const line of lines){
      if(!line.trim())continue;
      const header=JSON.parse(line);
      return header?.type==='session'&&header.id===sessionId&&(header.cwd??'')===file.cwd;
    }
    return false;
  }catch(error){
    if(error instanceof SyntaxError||(error as NodeJS.ErrnoException).code==='ENOENT')return false;
    throw error;
  }finally{lines.close();input.destroy();}
}

interface PiManagerOptions {
  resolveProject:(projectId:string)=>{id:string;root:string};
  emit:(event:RevuPiEvent)=>void;
}

function errorMessage(error:unknown){return error instanceof Error?error.message:String(error);}
class PreparationNeedsInput extends Error {}
const valueRecord=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'?value as Record<string,unknown>:{};
const numberValue=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:0;
function usageCostBreakdown(entries:unknown[]){
  const totals=new Map<string,{key:string;cost:number;tokens:number}>();
  for(const rawEntry of entries){
    const entry=valueRecord(rawEntry);const message=valueRecord(entry.message);let key:string|undefined;let usage:Record<string,unknown>|undefined;
    if(entry.type==='message'&&message.role==='assistant'){
      key=`${String(message.provider??'')}/${String(message.responseModel??message.model??'')}`;usage=valueRecord(message.usage);
    }else if(entry.type==='usage'){
      key=`${String(entry.provider??'')}/${String(entry.model??'')}`;usage=valueRecord(entry.usage);
    }else if(entry.type==='message'&&message.role==='toolResult'&&message.usage){key='Tools/summaries';usage=valueRecord(message.usage);
    }else if((entry.type==='branch_summary'||entry.type==='compaction')&&entry.usage){key='Tools/summaries';usage=valueRecord(entry.usage);}
    if(!key||!usage)continue;
    const current=totals.get(key)??{key,cost:0,tokens:0};
    current.cost+=numberValue(valueRecord(usage.cost).total);
    current.tokens+=numberValue(usage.input)+numberValue(usage.output)+numberValue(usage.cacheRead)+numberValue(usage.cacheWrite);
    totals.set(key,current);
  }
  return [...totals.values()].filter(item=>item.cost>0||item.tokens>0).sort((a,b)=>b.cost-a.cost);
}
function warmingDollars(value:number){return value<0?`-$${Math.abs(value).toFixed(3)}`:`$${value.toFixed(3)}`;}
function warmingEconomics(decision:CacheWarmingDecision){
  if(!decision.economicsAvailable)return 'cache economics unavailable';
  const probability=Math.round(decision.continuationProbability*100);const probabilityText=decision.phase==='streaming'
    ?`${probability}% continuation probability while agent is running`:`${probability}% continuation probability`;
  return `${probabilityText}, expected savings ${warmingDollars(decision.expectedSavings)} ${decision.action==='warm'?'>=':'<'} $0.050`;
}
function warmingDecisionTime(nextWarmAt?:number){
  if(nextWarmAt===undefined||nextWarmAt<=Date.now())return 'Decision now';
  let remaining=Math.ceil((nextWarmAt-Date.now())/1000);const hours=Math.floor(remaining/3600);remaining%=3600;
  const minutes=Math.floor(remaining/60);const seconds=remaining%60;const parts:string[]=[];
  if(hours)parts.push(`${hours}h`);if(minutes)parts.push(`${minutes}m`);if(seconds||!parts.length)parts.push(`${seconds}s`);
  return `Decision in ${parts.join(' ')}`;
}
function formatWarmingStatus(status?:CacheWarmingStatus){
  if(!status)return 'Inactive (cache warming unavailable)';const decision=status.decision;
  if(!decision||(status.state==='inactive'&&!decision.economicsAvailable&&!status.extensionOverride))return `Inactive (${status.reason??'unknown reason'})`;
  const details=status.extensionOverride?`extension override, ${warmingEconomics(decision)}`:`${warmingEconomics(decision)} -> ${decision.action}`;
  if(status.state==='inactive')return `Stopped (${details})`;
  if(status.state==='refreshing')return `Warming cache (${details})`;
  return `${warmingDecisionTime(status.nextWarmAt)} (${details})`;
}

export class PiManager {
  private readonly runtimes=new Map<string,RuntimeHandle>();
  private chatSettingsRevision=0;
  private chatSettingsWrite:Promise<void>=Promise.resolve();
  private readonly retainedQueues=new Map<string,PiQueueState>();
  private readonly retainedQueueRevisions=new Map<string,number>();
  private readonly activityCache=new Map<string,{modifiedAt:number;runCount:number;lastInputAt:number}>();
  private readonly treeOperations=new Map<string,TreeOperation>();
  private readonly branchWrites=new Map<string,number>();
  private readonly trustDecisions=new Map<string,boolean>();
  private readonly trustPrompts=new Map<string,Promise<boolean>>();
  private readonly trustRequests=new Map<string,{cwd:string;projectId:string;resolve:(choice:PiTrustChoice|null)=>void}>();
  private readonly clientTrust=new WeakMap<RpcClient,boolean>();
  private readonly clientCwd=new WeakMap<RpcClient,string>();
  private readonly resourceOperations=new Set<string>();
  private changingTrust=false;
  private changingRuntime=false;
  private readonly clients=new Set<RpcClient>();
  private readonly resourceLoads=new Set<Promise<unknown>>();
  private readonly sessionStarts=new Map<string,Promise<RuntimeHandle>>();
  private readonly historyFiles=new Map<string,HistoryFile>();
  private readonly latestLookups=new Map<string,Promise<Awaited<ReturnType<PiManager['listedSessions']>>[number]|undefined>>();
  private draft?:{projectId:string;id:string;ready:Promise<RuntimeHandle>};
  private readonly hiddenDrafts=new Set<string>();
  private hasProjects=false;
  private runtimeGeneration=0;
  private readonly standby=new PiStandby(async()=>{
    const paths=this.runtimePaths();
    const neutral=await runtimeLaunch(this.runtimeConfig,paths,paths.root,paths.root);
    return spawnStandby(neutral.command,neutral.prefix,paths.root);
  });
  enableStandby(hasProjects:boolean){
    if(this.hasProjects&&!hasProjects)this.runtimeGeneration++;
    this.hasProjects=hasProjects;
    this.standby.enable(hasProjects&&!this.changingRuntime);
  }
  private runtimeConfig:PiRuntimeConfig={kind:'native'};
  private readonly cwdRequests=new Map<string,{projectId:string;resolve:(accept:boolean)=>void}>();
  private trustModulePromise?:Promise<PiTrustModule>;
  private selectedSessionId:string|null=null;
  private selectionRevision=0;
  private readonly idleTimers=new IdleRuntimeTimers();
  private retainedTabs=new Set<string>();
  private modulePromise:Promise<PiModule>|null=null;
  private readonly agentDir:string;
  private readonly nativeSessionsDir=nativePiSessionsDir();
  private readonly secretsPath:string;
  private readonly sessionFolderSettingsPath:string;
  private sessionFolder?:string;

  constructor(private readonly options:PiManagerOptions){
    this.agentDir=join(app.getPath('userData'),'pi-agent');
    this.secretsPath=join(app.getPath('userData'),'pi-api-keys.bin');
    this.sessionFolderSettingsPath=join(app.getPath('userData'),'pi-session-folder.json');
    process.env.PI_SKIP_VERSION_CHECK='1';
  }

  async initialize(){
    try{const saved=JSON.parse(await readFile(join(app.getPath('userData'),'pi-runtime.json'),'utf8'));if(saved.kind==='native'||saved.kind==='wsl')this.runtimeConfig={kind:saved.kind,distribution:typeof saved.distribution==='string'?saved.distribution:undefined,nativeShellPath:typeof saved.nativeShellPath==='string'?saved.nativeShellPath:undefined};}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('Could not load Pi runtime settings.',error);}
    try{
      const saved=JSON.parse(await readFile(this.sessionFolderSettingsPath,'utf8')) as {sessionDir?:unknown};
      if(typeof saved.sessionDir==='string'&&saved.sessionDir.trim())this.sessionFolder=resolve(saved.sessionDir);
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')console.warn('Could not load the Pi session folder setting.',error);}
  }

  private module(){
    if(!this.modulePromise){
      const path=app.isPackaged
        ?join(process.resourcesPath,'pi','app','bundle','index.js')
        :join(app.getAppPath(),'.pi-runtime','app','bundle','index.js');
      this.modulePromise=import(pathToFileURL(path).href) as Promise<PiModule>;
    }
    return this.modulePromise;
  }
  private project(projectId:string){return this.options.resolveProject(projectId);}
  private queueKey(projectId:string,sessionId:string){return `${projectId}\u0000${sessionId}`;}
  private retainedQueue(projectId:string,sessionId:string){return this.retainedQueues.get(this.queueKey(projectId,sessionId))??emptyPiQueue();}
  private updateRetainedQueue(handle:Pick<RuntimeHandle,'projectId'|'sessionId'>,queue:PiQueueState){
    const normalized=cleanPiQueue(queue);const key=this.queueKey(handle.projectId,handle.sessionId);
    if(normalized.steering.length||normalized.followUp.length)this.retainedQueues.set(key,normalized);else this.retainedQueues.delete(key);
    this.retainedQueueRevisions.set(key,(this.retainedQueueRevisions.get(key)??0)+1);
    this.emit(handle,'retained-queue',normalized);return normalized;
  }
  private retainQueue(handle:Pick<RuntimeHandle,'projectId'|'sessionId'>,queue:PiQueueState){
    return this.updateRetainedQueue(handle,mergePiQueues(this.retainedQueue(handle.projectId,handle.sessionId),cleanPiQueue(queue)));
  }
  private captureLiveQueue(handle:RuntimeHandle){
    const mirrored=cleanPiQueue(handle.queue);if(!mirrored.steering.length&&!mirrored.followUp.length)return;const key=this.queueKey(handle.projectId,handle.sessionId);
    const existing=this.retainedQueue(handle.projectId,handle.sessionId);handle.queue=emptyPiQueue();this.updateRetainedQueue(handle,mergePiQueues(existing,mirrored));
    const revision=this.retainedQueueRevisions.get(key);void handle.client.clearQueue().then(cleared=>{
      if(this.retainedQueueRevisions.get(key)!==revision)return;this.updateRetainedQueue(handle,mergePiQueues(existing,cleared));
    }).catch(()=>{});
  }
  private emit(handle:Pick<RuntimeHandle,'sessionId'|'projectId'>,type:RevuPiEvent['type'],payload?:unknown){
    if(type==='status'||type==='extension-ui'||type==='bash'||type==='error')this.updateIdleTimer(handle.sessionId);
    this.options.emit({sessionId:handle.sessionId,projectId:handle.projectId,type,payload});
  }

  private async readSecrets():Promise<Record<string,string>>{
    let encrypted:Buffer;
    try{encrypted=await readFile(this.secretsPath);}catch(error){
      if((error as NodeJS.ErrnoException).code==='ENOENT')return {};
      throw error;
    }
    if(!safeStorage.isEncryptionAvailable())throw new Error('Secure credential storage is unavailable.');
    const parsed:unknown=JSON.parse(safeStorage.decryptString(encrypted));
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
  }

  private async writeSecrets(secrets:Record<string,string>){
    if(!safeStorage.isEncryptionAvailable())throw new Error('Secure credential storage is unavailable.');
    await mkdir(dirname(this.secretsPath),{recursive:true});
    await writeFile(this.secretsPath,safeStorage.encryptString(JSON.stringify(secrets)));
  }

  async listProviders():Promise<PiProviderStatus[]>{
    const secrets=await this.readSecrets();
    return PROVIDERS.map(provider=>{
      const key=secrets[provider.id];
      const maskedKey=key?(key.length<=4?'•'.repeat(key.length):`${'•'.repeat(key.length-4)}${key.slice(-4)}`):undefined;
      return {id:provider.id,name:provider.name,configured:!!key,maskedKey};
    });
  }

  async saveApiKey(providerId:string,key:string){
    if(!PROVIDERS.some(provider=>provider.id===providerId))throw new Error('Unknown model provider.');
    const value=key.trim();if(!value)throw new Error('API key is required.');
    const secrets=await this.readSecrets();secrets[providerId]=value;await this.writeSecrets(secrets);
    await this.disposeIdleRuntimes();
  }

  async removeApiKey(providerId:string){
    if(!PROVIDERS.some(provider=>provider.id===providerId))throw new Error('Unknown model provider.');
    const secrets=await this.readSecrets();delete secrets[providerId];await this.writeSecrets(secrets);
    await this.disposeIdleRuntimes();
  }


  private cliPath(){
    if(app.isPackaged)return join(process.resourcesPath,'pi','app','bundle','cli.js');
    return join(app.getAppPath(),'.pi-runtime','app','bundle','cli.js');
  }

  private runtimePaths(){return {root:app.isPackaged?join(process.resourcesPath,'pi'):join(app.getAppPath(),'.pi-runtime'),agentDir:this.agentDir,processDir:join(app.getPath('userData'),'pi-processes')};}
  async getRuntimeInfo():Promise<PiRuntimeInfo>{return runtimeInfo(this.runtimeConfig,this.runtimePaths());}
  async getRuntimeCwd(projectId:string){const cwd=this.project(projectId).root;return this.runtimeConfig.kind==='wsl'?wslPath(this.runtimeConfig.distribution!,cwd):cwd;}
  getExtensionRequests():PiExtensionPending[]{return [...this.runtimes.values()].filter(handle=>handle.ui.size).map(handle=>({projectId:handle.projectId,sessionId:handle.sessionId,requests:handle.ui.requests}));}
  async respondExtensionUI(projectId:string,sessionId:string,requestId:string,reply:PiExtensionReply){
    this.project(projectId);const handle=this.runtimes.get(sessionId);
    if(!handle||handle.projectId!==projectId)throw new Error('Question session is unavailable.');
    await handle.ui.reply(requestId,reply);
  }
  async respondSessionCwd(requestId:string,accept:boolean){if(typeof accept!=='boolean')throw new Error('Invalid directory recovery choice.');this.cwdRequests.get(requestId)?.resolve(accept);}
  private async checkSessionCwd(projectId:string,sessionId:string,path:string,config:PiRuntimeConfig,current:string,background=false){
    const saved=await sessionCwd(path);if(!saved||await directoryExists(config,saved))return;
    if(background)throw new PreparationNeedsInput();
    if(!await directoryExists(config,current))throw new Error('The current project directory is unavailable in the selected runtime.');
    const id=crypto.randomUUID();const accepted=new Promise<boolean>(resolve=>this.cwdRequests.set(id,{projectId,resolve}));
    this.options.emit({projectId,sessionId,type:'cwd-request',payload:{id,saved,current}});
    try{if(!await accepted)throw new Error('Session recovery cancelled.');return {path,saved,current};}finally{this.cwdRequests.delete(id);}
  }
  async setRuntime(config:PiRuntimeConfig):Promise<PiRuntimeChange>{
    if(!config||!['native','wsl'].includes(config.kind)||config.nativeShellPath!==undefined&&typeof config.nativeShellPath!=='string'||config.distribution!==undefined&&typeof config.distribution!=='string')throw new Error('Invalid runtime settings.');
    if(this.changingRuntime||this.changingTrust||this.cwdRequests.size)throw new Error('Wait for the current resource operation to finish.');
    this.changingRuntime=true;this.runtimeGeneration++;this.standby.enable(false);this.abandonNew();this.updateIdleTimers();
    const previous=this.runtimeConfig;const handles:RuntimeHandle[]=[];const changes:{path:string;saved:string;current:string}[]=[];
    const restarted:PiRuntimeChange['restarted']=[];const states=new Map<RuntimeHandle,Awaited<ReturnType<RpcClient['getState']>>>();let stopped=false;
    try{
      await Promise.allSettled([...this.resourceLoads]);
      if([...this.clients].some(client=>![...this.runtimes.values()].some(handle=>handle.client===client)))throw new Error('Wait for Pi resources to finish loading before switching runtime.');
      handles.push(...this.runtimes.values());
      for(const handle of handles){if(handle.ui.size||!['idle','error'].includes(handle.status)||handle.isCompacting||handle.bash||this.treeOperations.has(handle.sessionId)||this.resourceOperations.has(handle.sessionId))throw new Error('Answer pending questions and wait for all sessions and tools to finish before switching runtime.');
        const state=await handle.client.getState();if(state.isStreaming||state.isCompacting||!['idle','error'].includes(handle.status)||handle.bash)throw new Error('Wait for all sessions and tools to finish before switching runtime.');states.set(handle,state);}
      const info=await runtimeInfo(config,this.runtimePaths());if(!info.ready)throw new Error(info.error||'Runtime is unavailable.');config=info.config;
      for(const handle of handles)if(handle.sessionPath&&existsSync(handle.sessionPath)){const current=config.kind==='wsl'?await wslPath(config.distribution!,handle.cwd):handle.cwd;
        const change=await this.checkSessionCwd(handle.projectId,handle.sessionId,handle.sessionPath,config,current);if(change)changes.push(change);}
      for(const handle of handles)if(handle.ui.size||!['idle','error'].includes(handle.status)||handle.isCompacting||handle.bash)throw new Error('Wait for all sessions and tools to finish before switching runtime.');
      for(const handle of handles)await this.disposeRuntime(handle.sessionId);stopped=true;
      for(const change of changes)await replaceSessionCwd(change.path,change.saved,change.current);
      this.runtimeConfig=config;
      for(const handle of handles){const state=states.get(handle)!;const path=handle.sessionPath&&existsSync(handle.sessionPath)?handle.sessionPath:undefined;
        const next=await this.startRuntime(handle.projectId,handle.sessionId,path,true);const models=await next.client.getAvailableModels();
        if(state.model&&models.some(model=>model.provider===state.model!.provider&&model.id===state.model!.id))await next.client.setModel(state.model.provider,state.model.id);
        await next.client.setThinkingLevel(state.thinkingLevel);await next.client.setAutoCompaction(state.autoCompactionEnabled);if(state.sessionName)await next.client.setSessionName(state.sessionName);
        this.updateRetainedQueue(next,this.retainedQueue(handle.projectId,handle.sessionId));restarted.push({previousId:handle.sessionId,snapshot:await this.snapshot(next)});}
      await mkdir(app.getPath('userData'),{recursive:true});await writeFile(join(app.getPath('userData'),'pi-runtime.json'),JSON.stringify(config,null,2));
      const response={info,restarted};this.options.emit({projectId:'',sessionId:'',type:'runtime-changed',payload:response});return response;
    }catch(error){
      if(stopped){for(const item of restarted)await this.disposeRuntime(item.snapshot.sessionId);for(const handle of handles)await this.disposeRuntime(handle.sessionId);
        this.runtimeConfig=previous;for(const change of changes){if(await sessionCwd(change.path)===change.current)await replaceSessionCwd(change.path,change.current,change.saved);}
        const restored:PiRuntimeChange['restarted']=[];for(const handle of handles){try{const next=await this.startRuntime(handle.projectId,handle.sessionId,handle.sessionPath&&existsSync(handle.sessionPath)?handle.sessionPath:undefined,true);const state=states.get(handle)!;if(state.model&&state.model.provider!=='unknown')await next.client.setModel(state.model.provider,state.model.id);await next.client.setThinkingLevel(state.thinkingLevel);await next.client.setAutoCompaction(state.autoCompactionEnabled);restored.push({previousId:handle.sessionId,snapshot:await this.snapshot(next)});}catch(restoreError){this.emit(handle,'error',errorMessage(restoreError));}}
        this.options.emit({projectId:'',sessionId:'',type:'runtime-changed',payload:{info:await this.getRuntimeInfo(),restarted:restored}});
      }throw error;
    }finally{this.changingRuntime=false;this.enableStandby(this.hasProjects);this.updateIdleTimers();}
  }

  private async sessionLocation(cwd:string){
    const {SettingsManager}=await this.module();
    const configured=process.env.PI_CODING_AGENT_SESSION_DIR?.trim()||SettingsManager.create(cwd,this.agentDir).getSessionDir()?.trim()||this.sessionFolder;
    if(configured)return {dir:isAbsolute(configured)?configured:resolve(cwd,configured),custom:true};
    return {dir:nativePiSessionDir(cwd),custom:false};
  }

  private async createClient(cwd:string,sessionPath?:string,ephemeral=false,projectId='',trustRestart=false,expectedId?:string,background=false){
    const generation=this.runtimeGeneration;
    if((this.changingTrust||this.changingRuntime)&&!trustRestart)throw new Error('Wait for the current resource operation to finish.');
    const {RpcClient}=await this.module();const trusted=await this.ensureProjectTrust(cwd,projectId,background,true);if(projectId)this.project(projectId);
    const config=this.runtimeConfig;const {dir}=await this.sessionLocation(cwd);const paths=this.runtimePaths();
    const {SettingsManager}=await this.module();const nativeShell=config.kind==='native'?SettingsManager.create(cwd,this.agentDir,{projectTrusted:trusted===true}).getShellPath():undefined;
    const launch=await runtimeLaunch(config,{...paths,nativeShell},cwd,dir);
    if(sessionPath){const change=await this.checkSessionCwd(projectId,expectedId??'',sessionPath,config,launch.cwd,background);if(change)await replaceSessionCwd(change.path,change.saved,change.current);}
    if(projectId)this.project(projectId);if((this.changingTrust||this.changingRuntime)&&!trustRestart)throw new Error('Runtime changed. Try again.');
    const targetPath=launch.targetPath;
    const extensions=await Promise.all(['ask-user.ts','pin-code.ts','subagent/index.ts'].map(name=>targetPath(join(paths.root,'app','revu-extensions',name))));
    const trustFlags=trusted===undefined?[]:[trusted?'--approve':'--no-approve'];
    const args=[...trustFlags,...extensions.flatMap(path=>['--extension',path]),'--session-dir',await targetPath(dir),'--append-system-prompt',`Runtime: ${config.kind==='wsl'?'WSL/'+config.distribution:process.platform==='darwin'?'macOS':'Windows'}; cwd: ${launch.cwd}. Historical paths may differ.`];
    if(sessionPath)args.push('--session',await targetPath(sessionPath));else if(ephemeral)args.push('--no-session');
    const env:Record<string,string>={...launch.env,PI_SKIP_VERSION_CHECK:'1',REVU_PI_SESSION_ID:!sessionPath?expectedId??'':''};const secrets=await this.readSecrets();for(const provider of PROVIDERS)env[provider.env]=secrets[provider.id]??'';
    const cli=await targetPath(this.cliPath());
    const standbyProcess=ephemeral?undefined:await this.standby.take();
    try{
      if(generation!==this.runtimeGeneration)throw new Error('Runtime changed. Try again.');
      if(projectId)this.project(projectId);
    }catch(error){standbyProcess?.stdin.end();throw error;}
    const client=new RpcClient({cwd,cliPath:this.cliPath(),args,launchCommand:launch.command,launchArgs:[...launch.prefix,cli],standbyProcess,
      bootstrap:JSON.stringify({cwd:launch.cwd,env,pidFile:launch.pidFile,cli,args:['--mode','rpc',...args]}),stopProcess:launch.stop} as unknown as ConstructorParameters<PiModule['RpcClient']>[0]) as unknown as RpcClient;
    const getState=client.getState.bind(client);
    client.getState=async()=>{
      const state=await getState(),resolved=(state as {projectTrusted?:boolean}).projectTrusted;
      if(typeof resolved==='boolean')this.clientTrust.set(client,resolved);
      return config.kind==='wsl'&&state.sessionFile?{...state,sessionFile:launch.hostPath(state.sessionFile)}:state;
    };
    this.clients.add(client);const stop=client.stop.bind(client);client.stop=async()=>{try{await stop();}finally{this.clients.delete(client);}};
    if(trusted!==undefined)this.clientTrust.set(client,trusted);this.clientCwd.set(client,launch.cwd);return client;
  }

  private async listedSessions(projectId:string,scope:PiSessionScope){
    const project=this.project(projectId);const {SessionManager}=await this.module();const location=await this.sessionLocation(project.root);
    if(scope==='current'&&(!location.custom||process.platform!=='win32'))return SessionManager.list(project.root,location.dir);
    if(location.custom){
      const sessions=await SessionManager.listAll(location.dir);
      if(scope==='all')return sessions;
      // Pi's shared-directory filter compares cwd using the host's path rules.
      const projectKey=piSessionProjectKey(project.root);
      return sessions.filter(session=>piSessionProjectKey(piSessionHostPath(session.cwd))===projectKey);
    }
    let entries;
    try{entries=await readdir(this.nativeSessionsDir,{withFileTypes:true});}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
    const batches=await Promise.all(entries.filter(entry=>entry.isDirectory()||entry.isSymbolicLink())
      .map(entry=>SessionManager.listAll(join(this.nativeSessionsDir,entry.name))));
    const byPath=new Map<string,(typeof batches)[number][number]>();
    for(const session of batches.flat())byPath.set(this.sessionPathKey(session.path),session);
    return [...byPath.values()].sort((a,b)=>b.modified.getTime()-a.modified.getTime());
  }

  private async findSession(projectId:string,sessionId:string,scope:PiSessionScope='current'){
    const sessions=await this.listedSessions(projectId,scope);
    const session=sessions.find(item=>item.id===sessionId);
    if(!session)throw new Error('Session not found.');
    return session;
  }

  private sessionPathKey(path:string){const normalized=piSessionHostPath(path).replace(/\\/g,'/');return process.platform==='win32'?normalized.toLocaleLowerCase():normalized;}

  private summaries(projectId:string,scope:PiSessionScope,listed:Awaited<ReturnType<PiModule['SessionManager']['list']>>):PiSessionSummary[]{
    const idsByPath=new Map(listed.map(session=>[this.sessionPathKey(session.path),session.id]));
    return listed.map(session=>({
      id:session.id,projectId,cwd:piSessionHostPath(session.cwd),name:session.name||session.firstMessage.trim().slice(0,80)||'New Chat',hasName:!!session.name,scope,
      firstMessage:session.firstMessage,createdAt:session.created.getTime(),modifiedAt:session.modified.getTime(),
      runCount:0,status:this.runtimes.get(session.id)?.status??'idle' as PiRuntimeStatus,hasSessionFile:true,
      isCompacting:this.runtimes.get(session.id)?.isCompacting,
      question:!!this.runtimes.get(session.id)?.ui.size,
      parentSessionId:session.parentSessionPath?idsByPath.get(this.sessionPathKey(session.parentSessionPath)):undefined,
    }));
  }

  async listSessions(projectId:string,scope:PiSessionScope='current'):Promise<PiSessionCatalog>{
    const project=this.project(projectId);const pi=await this.module();
    const listed=(await this.listedSessions(projectId,scope)).filter(session=>!this.hiddenDrafts.has(session.id));
    const result:PiSessionSummary[]=this.summaries(projectId,scope,listed).map((summary,index)=>{
      const file=listed[index];
      const activity=this.sessionActivity(pi,file.path,summary.modifiedAt);
      const runtime=this.runtimes.get(summary.id);
      const inputAt=Math.max(activity.lastInputAt,runtime?.lastInputAt??0);
      const historyAt=inputAt?Math.max(summary.createdAt,inputAt):file.messageCount?summary.modifiedAt:null;
      if(!file.messageCount&&runtime?.firstLiveInput&&!summary.hasName)summary.name=runtime.firstLiveInput.text;
      return {...summary,runCount:activity.runCount,historyAt};
    });
    if(scope==='current')for(const runtime of this.runtimes.values()){
      if(runtime.projectId!==projectId||this.hiddenDrafts.has(runtime.sessionId)||result.some(item=>item.id===runtime.sessionId))continue;
      const first=runtime.firstLiveInput;
      result.unshift({id:runtime.sessionId,projectId,cwd:project.root,name:first?.text??'New Chat',hasName:false,scope,firstMessage:first?.text??'',createdAt:first?.time??Date.now(),
        modifiedAt:runtime.lastInputAt??Date.now(),historyAt:runtime.lastInputAt??null,runCount:0,status:runtime.status,hasSessionFile:!!runtime.sessionPath&&existsSync(runtime.sessionPath),isCompacting:runtime.isCompacting,question:!!runtime.ui.size});
    }
    const groups=new Map<string,PiSessionCatalog['groups'][number]>();
    for(const {cwd} of result){
      if(!cwd)continue;
      const key=piSessionProjectKey(cwd);
      if(!groups.has(key))groups.set(key,{key,name:basename(cwd)||cwd,cwd,available:piSessionProjectAvailable(cwd)});
    }
    return {groups:[...groups.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.cwd.localeCompare(b.cwd)),
      sessions:result.sort((a,b)=>b.modifiedAt-a.modifiedAt)};
  }

  async searchSessions(projectId:string,query:string,sort:PiSessionSort,scope:PiSessionScope='current'):Promise<PiSessionSearchResult[]>{
    const pi=await this.module();const listed=await this.listedSessions(projectId,scope);
    const summaries=this.summaries(projectId,scope,listed);
    return searchPiSessions(listed.map((session,index)=>({summary:{...summaries[index],
      runCount:this.sessionActivity(pi,session.path,session.modified.getTime()).runCount},allMessagesText:session.allMessagesText})),query,sort);
  }

  private sessionActivity(pi:PiModule,path:string,modifiedAt:number){
    const cached=this.activityCache.get(path);if(cached?.modifiedAt===modifiedAt)return cached;
    let activity={runCount:0,lastInputAt:0};
    try{
      const history=parseStoredSession(pi,readFileSync(path,'utf8'));
      if(history)activity=piSessionActivity(history.session.getBranch());
    }catch{/* Session files can disappear during a catalog refresh. */}
    this.activityCache.set(path,{modifiedAt,...activity});return activity;
  }

  private noteUserInput(handle:RuntimeHandle,text:string,time:number){
    handle.firstLiveInput??={text:inputText(text).trim().slice(0,80)||'New Chat',time};
    handle.lastInputAt=Math.max(handle.lastInputAt??0,time);
    this.emit(handle,'sessions-changed');
  }

  private async startRuntime(projectId:string,sessionId?:string,sessionPath?:string,trustRestart=false,background=false){
    const provisional=sessionId??crypto.randomUUID();
    const project=this.project(projectId);const client=await this.createClient(project.root,sessionPath,false,projectId,trustRestart,provisional,background);
    const ui=new PiExtensionUI((id,reply)=>client.respondExtensionUI({id,...reply}),()=>this.emit(handle,'extension-ui',ui.requests));
    const handle:RuntimeHandle={sessionId:provisional,projectId,cwd:project.root,runtimeCwd:this.clientCwd.get(client)??project.root,ui,client,status:'starting',sessionPath,queue:emptyPiQueue(),unsubscribe:()=>{}};
    handle.unsubscribe=client.onEvent(event=>this.onEvent(handle,event));
    this.runtimes.set(provisional,handle);
    try{
      let loadedRevision=this.chatSettingsRevision;
      const starting=client.start();
      if(this.hiddenDrafts.has(provisional)&&this.draft?.id!==provisional)void this.disposeRuntime(provisional);
      await starting;
      this.project(projectId);
      const state=await client.getState();
      while(loadedRevision!==this.chatSettingsRevision){
        loadedRevision=this.chatSettingsRevision;
        await client.reloadSettings();
      }
      if(this.runtimes.get(provisional)!==handle)throw new Error('Session was closed during startup.');
      handle.sessionId=state.sessionId;handle.sessionPath=state.sessionFile;handle.status=state.isStreaming?'running':'idle';
      if(sessionId&&sessionId!==state.sessionId)throw new Error('Pi opened a different session than requested.');
      if(provisional!==handle.sessionId)this.runtimes.delete(provisional);
      this.runtimes.set(handle.sessionId,handle);
      this.emit(handle,'status',handle.status);
      return handle;
    }catch(error){
      if(this.runtimes.get(provisional)===handle)this.runtimes.delete(provisional);
      handle.ui.clear();handle.unsubscribe();await client.stop().catch(()=>{});throw error;
    }
  }

  private async ensureRuntime(projectId:string,sessionId:string,path?:string,background=false):Promise<RuntimeHandle>{
    if(this.changingTrust||this.changingRuntime||this.resourceOperations.has(sessionId))throw new Error('Wait for the current resource operation to finish.');
    const key=this.queueKey(projectId,sessionId);
    const pending=this.sessionStarts.get(key);
    if(pending){
      try{return await pending;}catch(error){if(background||!(error instanceof PreparationNeedsInput))throw error;}
      return this.ensureRuntime(projectId,sessionId,path);
    }
    const existing=this.runtimes.get(sessionId);
    if(existing){if(existing.projectId!==projectId)throw new Error('Session does not belong to this project.');return existing;}
    const task=(async()=>{
      const preview=this.historyFiles.get(key);
      const sessionPath=path??(preview&&await matchesHistoryFile(preview,sessionId)?preview.path:(await this.findSession(projectId,sessionId)).path);
      return this.startRuntime(projectId,sessionId,sessionPath,false,background);
    })();
    this.sessionStarts.set(key,task);
    try{return await task;}finally{this.sessionStarts.delete(key);}
  }

  async latestSession(projectId:string,prepare=true){
    let lookup=this.latestLookups.get(projectId);
    if(!lookup){
      lookup=this.listedSessions(projectId,'current').then(items=>items.reduce<typeof items[number]|undefined>(
        (latest,item)=>!latest||item.modified>latest.modified?item:latest,undefined));
      this.latestLookups.set(projectId,lookup);
    }
    const generation=this.runtimeGeneration;
    try{
      const latest=await lookup;if(!latest)return null;
      if(!prepare)this.historyFiles.set(this.queueKey(projectId,latest.id),{path:latest.path,cwd:latest.cwd});
      if(prepare&&this.hasProjects&&generation===this.runtimeGeneration){
        try{await this.ensureRuntime(projectId,latest.id,latest.path,true);}
        catch(error){if(!(error instanceof PreparationNeedsInput))throw error;}
      }
      return {id:latest.id,ready:this.runtimes.has(latest.id)};
    }finally{if(this.latestLookups.get(projectId)===lookup)this.latestLookups.delete(projectId);}
  }

  prepareNew(projectId:string){
    if(this.draft?.projectId!==projectId){
      this.abandonNew();
      const id=crypto.randomUUID();this.hiddenDrafts.add(id);
      const ready=this.startRuntime(projectId,id);
      this.draft={projectId,id,ready};
      void ready.catch(()=>{if(this.draft?.id===id)this.draft=undefined;this.hiddenDrafts.delete(id);});
    }
    return this.draft!.ready;
  }
  async preparedDraftModel(projectId:string):Promise<PiModelSummary|undefined>{
    const {client}=await this.prepareNew(projectId),state=await client.getState();
    if(!state.model)return;
    const warning=(state as {subscriptionWarning?:PiSessionSnapshot['subscriptionWarning']}).subscriptionWarning;
    return {provider:state.model.provider,id:state.model.id,reasoning:!!state.model.reasoning,contextWindow:state.model.contextWindow,
      subscriptionWarning:warning?.text};
  }
  abandonNew(projectId?:string){
    const draft=this.draft;if(!draft||projectId&&draft.projectId!==projectId)return;
    this.draft=undefined;
    if(this.runtimes.get(draft.id)?.status==='starting')void this.disposeRuntime(draft.id);
    void draft.ready.then(()=>this.disposeRuntime(draft.id)).catch(()=>{}).finally(()=>this.hiddenDrafts.delete(draft.id));
  }

  private async stableRuntime(projectId:string,sessionId:string){
    const existing=this.runtimes.get(sessionId);
    if(existing?.status==='error')await this.disposeRuntime(sessionId);
    const handle=await this.ensureRuntime(projectId,sessionId);
    if(handle.ui.size)throw new Error('Answer the pending question first.');
    if(handle.status==='starting'||handle.status==='running'||handle.status==='stopping')
      throw new Error('Wait for the session to finish before using this action.');
    const state=await handle.client.getState();
    if(state.isStreaming||state.isCompacting)throw new Error('Wait for the session to finish before using this action.');
    if(!state.sessionFile||!existsSync(state.sessionFile))throw new Error('Send a message before using this action.');
    handle.sessionPath=state.sessionFile;
    return handle;
  }

  private async replaceRuntimeSession(handle:RuntimeHandle,previousId:string){
    const state=await handle.client.getState();
    if(!state.sessionId||!state.sessionFile)throw new Error('Pi did not create the new session.');
    this.idleTimers.cancel(previousId);this.runtimes.delete(previousId);
    const previousQueueKey=this.queueKey(handle.projectId,previousId);const retained=this.retainedQueue(handle.projectId,previousId);this.retainedQueues.delete(previousQueueKey);this.retainedQueueRevisions.delete(previousQueueKey);
    handle.sessionId=state.sessionId;handle.sessionPath=state.sessionFile;handle.status='idle';handle.error=undefined;handle.queue=emptyPiQueue();
    handle.firstLiveInput=undefined;handle.lastInputAt=undefined;
    if(retained.steering.length||retained.followUp.length){const queueKey=this.queueKey(handle.projectId,handle.sessionId);this.retainedQueues.set(queueKey,retained);this.retainedQueueRevisions.set(queueKey,1);}
    this.runtimes.set(handle.sessionId,handle);this.selectRuntime(handle.sessionId);
    return handle;
  }

  async openSession(projectId:string,sessionId:string){
    this.selectRuntime(sessionId);
    return this.getSessionSnapshot(projectId,sessionId);
  }

  async readSessionHistory(projectId:string,sessionId:string,discovered?:HistoryFile){
    this.project(projectId);
    const handle=this.runtimes.get(sessionId);
    if(handle&&handle.projectId!==projectId)throw new Error('Session does not belong to this project.');
    const key=this.queueKey(projectId,sessionId);
    let file=discovered??this.historyFiles.get(key);
    if(!file||!existsSync(file.path)){
      const sessions=await this.listedSessions(projectId,'current');
      file=sessions.find(item=>item.id===sessionId);
      if(!file)return null;
    }
    const pi=await this.module();
    let text:string;
    try{text=await readFile(file.path,'utf8');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
    const history=parseStoredSession(pi,text);
    if(!history||history.header.id!==sessionId||(history.header.cwd??'')!==file.cwd){
      this.historyFiles.delete(key);
      throw new Error('The session file no longer matches this chat.');
    }
    const {header,stableEntryIds,session}=history;
    const context=session.buildSessionContext();
    const current=this.runtimes.get(sessionId);
    if(current&&current.projectId!==projectId)throw new Error('Session does not belong to this project.');
    const snapshot:PiSessionSnapshot={
      projectId,sessionId,cwd:current?.runtimeCwd??header.cwd,status:current?.status??'idle',
      name:session.getSessionName()||'New Chat',messages:context.messages,thinkingLevel:context.thinkingLevel as PiThinkingLevel,
      availableThinkingLevels:[],autoCompactionEnabled:true,isCompacting:!!current?.isCompacting,
      queue:current?.queue,retainedQueue:this.retainedQueue(projectId,sessionId),bash:current?.bash,error:current?.error,
      extensionRequests:current?.ui.requests,
    };
    this.project(projectId);
    this.historyFiles.set(key,{path:file.path,cwd:file.cwd});
    // Pi assigns random entry IDs when migrating v1. Only the eventual persisted IDs can be used for navigation.
    const entries=stableEntryIds?{entries:session.getEntries(),leafId:session.getLeafId()} as PiEntriesResponse:{entries:[],leafId:null};
    return {snapshot,entries};
  }

  async prepareSession(projectId:string,sessionId:string,background=true):Promise<void|'needs-input'>{
    this.selectRuntime(sessionId);
    try{
      const handle=await this.ensureRuntime(projectId,sessionId,undefined,background);
      if(this.runtimes.get(sessionId)!==handle)throw new Error(handle.error??'Session closed during preparation.');
    }
    catch(error){if(background&&error instanceof PreparationNeedsInput)return 'needs-input';throw error;}
  }

  async getSessionSnapshot(projectId:string,sessionId:string){
    return this.snapshot(await this.ensureRuntime(projectId,sessionId));
  }

  leaveSession(sessionId:string){
    if(this.selectedSessionId===sessionId)this.selectRuntime(null);
  }

  retainSessionTabs(sessionIds:string[]){
    const next=new Set(sessionIds.slice(0,6));
    if(next.size===this.retainedTabs.size&&[...next].every(id=>this.retainedTabs.has(id)))return;
    this.retainedTabs=next;
    this.updateIdleTimers();
  }

  async discoveredSession(projectId:string,sessionId:string){
    const session=await this.findSession(projectId,sessionId,'all');
    const cwd=piSessionHostPath(session.cwd);
    if(!piSessionProjectAvailable(cwd))throw new Error('The session project folder no longer exists.');
    return {id:session.id,path:session.path,cwd,savedCwd:session.cwd};
  }

  async openSessionFile(projectId:string,sessionId:string,path:string){
    this.selectRuntime(sessionId);
    const handle=await this.ensureRuntime(projectId,sessionId,path);
    if(handle.projectId!==projectId)throw new Error('Session is already open in another project.');
    return this.snapshot(handle);
  }

  async getSessionInfo(projectId:string,sessionId:string):Promise<PiSessionInfo>{
    const handle=await this.ensureRuntime(projectId,sessionId);
    const [stats,warming,state,entryResponse]=await Promise.all([
      handle.client.getSessionStats(),handle.client.getCacheWarmingInfo(),handle.client.getState(),handle.client.getEntries(),
    ]);
    const input=stats.tokens.input+stats.tokens.cacheRead+stats.tokens.cacheWrite;
    const breakdown=usageCostBreakdown(entryResponse.entries as unknown[]);const selectedModelKey=`${state.model?.provider}/${state.model?.id}`;
    const costBreakdown=breakdown.length>1||breakdown[0]?.key!==selectedModelKey?breakdown:[];
    const decision=warming.status?.decision;const waste=warming.cacheWaste;
    return {file:stats.sessionFile??'In-memory',id:stats.sessionId,name:state.sessionName||undefined,
      messages:{total:stats.totalMessages,user:stats.userMessages,assistant:stats.assistantMessages,toolCalls:stats.toolCalls,toolResults:stats.toolResults},
      tokens:{input,cached:stats.tokens.cacheRead,uncached:stats.tokens.input+stats.tokens.cacheWrite,cacheWrite:stats.tokens.cacheWrite,
        output:stats.tokens.output,total:stats.tokens.total,cachePercent:input?stats.tokens.cacheRead/input*100:0},
      cacheWarming:{mode:warming.mode,status:formatWarmingStatus(warming.status),
        missPenalty:decision?.economicsAvailable?decision.missCost:undefined,refreshCost:decision?.economicsAvailable?decision.warmCost:undefined},
      cost:stats.cost,costBreakdown,
      cacheRebilled:waste.missedTokens>0?{cost:waste.missedCost,tokens:waste.missedTokens,missCount:waste.missCount}:undefined};
  }

  async newSession(projectId:string){
    const revision=this.selectionRevision;
    const pending=this.prepareNew(projectId);
    const draft=this.draft!;
    const handle=await pending;
    if(this.draft!==draft)throw new Error('New chat was closed.');
    this.draft=undefined;this.hiddenDrafts.delete(draft.id);
    if(revision===this.selectionRevision)this.selectRuntime(handle.sessionId);else this.updateIdleTimer(handle.sessionId);
    this.emit(handle,'sessions-changed');
    return this.snapshot(handle);
  }

  async getEntries(projectId:string,sessionId:string,sinceEntryId?:string):Promise<PiEntriesResponse>{
    const handle=await this.ensureRuntime(projectId,sessionId);
    if(handle.status==='starting'&&handle.ui.size)return {entries:[],leafId:null};
    const response=await handle.client.getEntries(sinceEntryId);
    return response as PiEntriesResponse;
  }

  async getSessionTree(projectId:string,sessionId:string):Promise<PiSessionTreeResponse>{
    const handle=await this.ensureRuntime(projectId,sessionId);return handle.client.getTree() as Promise<PiSessionTreeResponse>;
  }

  private assertTreeIdle(handle:RuntimeHandle){
    if(handle.ui.size)throw new Error('Answer the pending question first.');
    if(!['idle','error'].includes(handle.status)||handle.isCompacting||this.branchWrites.has(handle.sessionId)||handle.bash?.status==='running')
      throw new Error('Wait for the session to finish before switching branches.');
  }

  private assertNotSwitchingBranch(sessionId:string){
    if(this.treeOperations.get(sessionId)?.requireIdle)throw new Error('Wait for the branch switch to finish.');
  }

  private async writeBranchEntry<T>(sessionId:string,write:()=>Promise<T>){
    this.assertNotSwitchingBranch(sessionId);
    this.branchWrites.set(sessionId,(this.branchWrites.get(sessionId)??0)+1);
    try{return await write();}
    finally{
      const pending=this.branchWrites.get(sessionId)!-1;
      if(pending)this.branchWrites.set(sessionId,pending);else this.branchWrites.delete(sessionId);
    }
  }

  private async prepareTreeNavigation(handle:RuntimeHandle,requireIdle:boolean){
    if(handle.ui.size)throw new Error('Answer the pending question first.');
    if(requireIdle)this.assertTreeIdle(handle);
    let state=await handle.client.getState();
    if(requireIdle){
      this.assertTreeIdle(handle);
      if(state.isStreaming||state.pendingMessageCount>0)throw new Error('Wait for the session to finish before switching branches.');
    }else if(handle.status==='running'||handle.status==='stopping'||state.isStreaming){
      const cleared=await handle.client.clearQueue();this.retainQueue(handle,cleared);await handle.client.abort();handle.status='idle';this.emit(handle,'status','idle');
      state=await handle.client.getState();
    }
    if(state.isCompacting)throw new Error('Wait for the current compaction to finish before navigating the session tree.');
    if(!state.sessionFile||!existsSync(state.sessionFile))throw new Error('Send a message before using the session tree.');
    handle.sessionPath=state.sessionFile;return state.sessionFile;
  }

  async navigateSessionTree(projectId:string,sessionId:string,entryId:string,summarize:boolean,customInstructions?:string,requireIdle=false):Promise<PiTreeNavigationResponse>{
    if(this.treeOperations.has(sessionId))throw new Error('Session tree navigation is already in progress.');
    const operation:TreeOperation={cancelled:false};this.treeOperations.set(sessionId,operation);
    this.updateIdleTimer(sessionId);
    try{
      const handle=await this.ensureRuntime(projectId,sessionId);
      operation.requireIdle=requireIdle;
      let targetId=entryId;
      if(requireIdle){
        this.assertTreeIdle(handle);
        const appended=await handle.client.getEntries(entryId) as PiEntriesResponse;
        // The first appended child continues its parent's number. Siblings start other branches.
        for(const entry of appended.entries)if(entry.parentId===targetId)targetId=entry.id;
      }
      await this.prepareTreeNavigation(handle,requireIdle);
      if(operation.cancelled){const tree=await handle.client.getTree() as PiSessionTreeResponse;
        return {...tree,snapshot:await this.snapshot(handle),cancelled:true,aborted:true};}
      operation.abort=()=>handle.client.abortBranchSummary();
      const summaryId=crypto.randomUUID();
      if(summarize)this.emit(handle,'event',{type:'summary_operation_start',id:summaryId,kind:'branchSummary'});
      let result:Awaited<ReturnType<RpcClient['navigateTree']>>;
      try{
        if(requireIdle)this.assertTreeIdle(handle);
        result=await handle.client.navigateTree(targetId,{summarize,customInstructions});
        if(summarize)this.emit(handle,'event',{type:'summary_operation_end',id:summaryId,kind:'branchSummary',
          result:result.summaryEntry,cancelled:result.cancelled,aborted:result.aborted,skipped:!result.summaryEntry});
      }catch(error){
        if(summarize)this.emit(handle,'event',{type:'summary_operation_end',id:summaryId,kind:'branchSummary',errorMessage:errorMessage(error)});
        throw error;
      }
      const tree=await handle.client.getTree() as PiSessionTreeResponse;
      this.emit(handle,'sessions-changed');
      const [snapshot,entries]=await Promise.all([this.snapshot(handle),
        requireIdle&&!result.cancelled&&!result.aborted?handle.client.getEntries() as Promise<PiEntriesResponse>:undefined]);
      return {...tree,snapshot,...(entries&&{entries}),editorText:result.editorText,
        cancelled:result.cancelled,aborted:result.aborted};
    }finally{this.treeOperations.delete(sessionId);this.updateIdleTimer(sessionId);}
  }

  async abortSessionTreeNavigation(projectId:string,sessionId:string){
    this.project(projectId);const operation=this.treeOperations.get(sessionId);if(!operation)return;operation.cancelled=true;await operation.abort?.();
  }

  async setSessionEntryLabel(projectId:string,sessionId:string,entryId:string,label?:string):Promise<PiSessionTreeResponse>{
    if(this.treeOperations.has(sessionId))throw new Error('Wait for session tree navigation to finish.');
    const handle=await this.stableRuntime(projectId,sessionId);await this.writeBranchEntry(sessionId,()=>handle.client.setEntryLabel(entryId,label?.trim()||undefined));
    this.emit(handle,'sessions-changed');return handle.client.getTree() as Promise<PiSessionTreeResponse>;
  }

  async forkSession(projectId:string,sessionId:string,entryId:string):Promise<PiForkResponse>{
    const sessions=(await this.listSessions(projectId)).sessions;const source=sessions.find(item=>item.id===sessionId);
    if(!source)throw new Error('Session not found.');
    const handle=await this.stableRuntime(projectId,sessionId);const result=await handle.client.fork(entryId);
    if(result.cancelled)throw new Error('Fork was cancelled.');
    await this.replaceRuntimeSession(handle,sessionId);
    await handle.client.setSessionName(derivedPiSessionName(source.name,'Fork',sessions.map(item=>item.name)));
    this.emit(handle,'sessions-changed');
    return {snapshot:await this.snapshot(handle),selectedText:result.text};
  }

  async cloneSession(projectId:string,sessionId:string){
    const sessions=(await this.listSessions(projectId)).sessions;const source=sessions.find(item=>item.id===sessionId);
    if(!source)throw new Error('Session not found.');
    const handle=await this.stableRuntime(projectId,sessionId);const result=await handle.client.clone();
    if(result.cancelled)throw new Error('Clone was cancelled.');
    await this.replaceRuntimeSession(handle,sessionId);
    await handle.client.setSessionName(derivedPiSessionName(source.name,'Clone',sessions.map(item=>item.name)));
    this.emit(handle,'sessions-changed');
    return this.snapshot(handle);
  }

  async exportHtml(projectId:string,sessionId:string,outputPath:string){
    const handle=await this.stableRuntime(projectId,sessionId);
    const result=await handle.client.exportHtml(outputPath);
    return result.path;
  }

  async releaseSession(projectId:string,sessionId:string){
    this.project(projectId);const handle=this.runtimes.get(sessionId);
    if(handle&&handle.projectId!==projectId)throw new Error('Session does not belong to this project.');
    if(this.selectedSessionId===sessionId)this.selectedSessionId=null;
    if(!handle)return;
    this.idleTimers.cancel(sessionId);
    handle.closedTab=true;
    await handle.ui.cancel();
    if(this.runtimes.get(sessionId)===handle&&handle.closedTab)await this.updateIdleTimer(sessionId);
  }

  async sessionName(projectId:string,sessionId:string){
    const session=await this.findSession(projectId,sessionId);
    return session.name||session.firstMessage.trim().slice(0,80)||'New Chat';
  }

  private async snapshot(handle:RuntimeHandle):Promise<PiSessionSnapshot>{
    if(handle.status==='starting'&&handle.ui.size)return {sessionId:handle.sessionId,projectId:handle.projectId,status:'starting',cwd:handle.runtimeCwd,name:'New Chat',messages:[],thinkingLevel:'medium',availableThinkingLevels:[],autoCompactionEnabled:true,isCompacting:false,extensionRequests:handle.ui.requests};
    const [state,messages,levels,stats]=await Promise.all([
      handle.client.getState(),handle.client.getMessages(),handle.client.getAvailableThinkingLevels(),
      handle.client.getSessionStats().catch(()=>undefined),
    ]);
    handle.sessionPath=state.sessionFile;
    return {sessionId:handle.sessionId,projectId:handle.projectId,status:handle.status,cwd:handle.runtimeCwd,extensionRequests:handle.ui.requests,
      subscriptionWarning:(state as {subscriptionWarning?:PiSessionSnapshot['subscriptionWarning']}).subscriptionWarning,
      name:state.sessionName||'New Chat',messages,model:state.model?{
        provider:state.model.provider,id:state.model.id,contextWindow:state.model.contextWindow,
        reasoning:!!state.model.reasoning,
      }:undefined,thinkingLevel:state.thinkingLevel,availableThinkingLevels:levels,
      autoCompactionEnabled:state.autoCompactionEnabled,isCompacting:state.isCompacting,queue:handle.queue,
      retainedQueue:this.retainedQueue(handle.projectId,handle.sessionId),bash:handle.bash,
      usage:stats?this.mapUsage(stats):undefined,error:handle.error};
  }

  async prompt(projectId:string,sessionId:string,text:string){
    const message=text.trimEnd();if(!message.trim())throw new Error('Message is required.');
    const command=parsePiCommand(inputText(message));
    if(command&&PI_BUILTIN_COMMANDS.some(item=>item.name===command.name))throw new Error('Built-in commands must be handled by Revu.');
    const handle=await this.ensureRuntime(projectId,sessionId);
    this.assertNotSwitchingBranch(sessionId);
    if(handle.status==='running'||handle.status==='stopping')throw new Error('This session is already running.');
    handle.status='running';handle.error=undefined;this.emit(handle,'status','running');
    try{
      const disposition=await this.deliverInput(handle,'prompt',message);
      if(disposition!=='handled')await this.flushRetainedQueue(handle);
      if(disposition==='handled'){const state=await handle.client.getState();handle.status=state.isStreaming?'running':'idle';this.emit(handle,'status',handle.status);}
    }catch(error){this.fail(handle,error);throw error;}
  }

  private deliverInput(handle:RuntimeHandle,kind:'prompt'|'steer'|'followUp',wire:string){
    const input=unpackInput(wire);return input?.selections.length?handle.client.revuInput(kind==='followUp'?'follow_up':kind,input,wire):handle.client[kind](input?.text??wire);
  }
  private async flushRetainedQueue(handle:RuntimeHandle){
    const pending=this.retainedQueue(handle.projectId,handle.sessionId);let next={steering:[...pending.steering],followUp:[...pending.followUp]};
    try{
      while(next.steering.length){await this.validateQueue(handle,[next.steering[0]]);await this.deliverInput(handle,'steer',next.steering[0]);next=acceptPiQueueHead(next,'steering');this.updateRetainedQueue(handle,next);}
      while(next.followUp.length){await this.validateQueue(handle,[next.followUp[0]]);await this.deliverInput(handle,'followUp',next.followUp[0]);next=acceptPiQueueHead(next,'followUp');this.updateRetainedQueue(handle,next);}
    }catch(error){this.emit(handle,'event',{type:'retained_queue_error',message:errorMessage(error)});}
  }

  async steer(projectId:string,sessionId:string,text:string){
    const message=text.trim();if(!message)throw new Error('Message is required.');const handle=await this.ensureRuntime(projectId,sessionId);
    if(handle.status!=='running')throw new Error('Steering is only available while the session is running.');await this.validateQueue(handle,[message]);await this.deliverInput(handle,'steer',message);
  }

  async followUp(projectId:string,sessionId:string,text:string){
    const message=text.trim();if(!message)throw new Error('Message is required.');const handle=await this.ensureRuntime(projectId,sessionId);
    if(handle.status!=='running')throw new Error('Follow-up is only available while the session is running.');await this.validateQueue(handle,[message]);await this.deliverInput(handle,'followUp',message);
  }

  async withdrawInput(projectId:string,sessionId:string,kind:keyof PiQueueState,index:number,wire:string){
    const handle=this.runtimes.get(sessionId);if(!handle||handle.projectId!==projectId||!await handle.client.withdrawInput(kind,index,wire))throw new Error('This input is no longer queued.');
  }
  async clearQueue(projectId:string,sessionId:string):Promise<PiQueueState>{
    const handle=this.runtimes.get(sessionId);
    if(!handle){this.project(projectId);return this.updateRetainedQueue({projectId,sessionId},emptyPiQueue());}
    if(handle.projectId!==projectId)throw new Error('Session does not belong to this project.');
    const cleared=await handle.client.clearQueue();handle.queue=emptyPiQueue();this.updateRetainedQueue(handle,emptyPiQueue());return cleared;
  }

  async setRetainedQueue(projectId:string,sessionId:string,queue:PiQueueState){
    this.project(projectId);const handle=await this.ensureRuntime(projectId,sessionId);
    const existing=this.retainedQueue(projectId,sessionId);
    const added:string[]=[];
    for(const kind of ['steering','followUp'] as const){
      const remaining=[...existing[kind]];
      for(const text of queue[kind]){const index=remaining.indexOf(text);if(index>=0)remaining.splice(index,1);else added.push(text);}
    }
    await this.validateQueue(handle,added);return this.updateRetainedQueue({projectId,sessionId},queue);
  }

  async stop(projectId:string,sessionId:string){
    this.project(projectId);const handle=this.runtimes.get(sessionId);if(!handle)return;
    handle.status='stopping';this.emit(handle,'status','stopping');
    try{const cleared=await handle.client.clearQueue();this.retainQueue(handle,cleared);await handle.client.abort();}
    catch(error){this.fail(handle,error);throw error;}
  }

  async bash(projectId:string,sessionId:string,command:string,excludeFromContext:boolean):Promise<PiDirectBashState>{
    const value=command.trim();if(!value)throw new Error('Command is required.');const handle=await this.ensureRuntime(projectId,sessionId);
    this.assertNotSwitchingBranch(sessionId);
    if(handle.bash?.status==='running')throw new Error('Wait for the current Bash command to finish.');
    const started:PiDirectBashState={command:value,output:'',status:'running',excludeFromContext,startedAt:Date.now()};handle.bash=started;this.emit(handle,'bash',started);
    this.noteUserInput(handle,value,started.startedAt);
    try{
      const result=await handle.client.bash(value,excludeFromContext);const completed:PiDirectBashState={...started,...result,status:result.cancelled||result.exitCode===0?'done':'error'};
      handle.bash=completed;this.emit(handle,'bash',completed);handle.bash=undefined;this.emit(handle,'sessions-changed');return completed;
    }catch(error){const failed:PiDirectBashState={...started,output:handle.bash?.output??'',status:'error',error:errorMessage(error)};
      handle.bash=failed;this.emit(handle,'bash',failed);handle.bash=undefined;throw error;}
  }

  async abortBash(projectId:string,sessionId:string){const handle=await this.ensureRuntime(projectId,sessionId);await handle.client.abortBash();}
  async abortRetry(projectId:string,sessionId:string){const handle=await this.ensureRuntime(projectId,sessionId);await handle.client.abortRetry();}

  async compact(projectId:string,sessionId:string,customInstructions?:string):Promise<PiCompactionResponse>{
    const handle=await this.ensureRuntime(projectId,sessionId);
    this.assertNotSwitchingBranch(sessionId);
    if(handle.ui.size)throw new Error('Answer the pending question first.');
    if(handle.status==='running'||handle.status==='stopping')throw new Error('Stop the session before compacting context.');
    const summaryId=crypto.randomUUID();
    this.emit(handle,'event',{type:'summary_operation_start',id:summaryId,kind:'compaction',reason:'manual'});
    let result:Awaited<ReturnType<RpcClient['compact']>>;
    try{
      result=await this.writeBranchEntry(sessionId,()=>handle.client.compact(customInstructions?.trim()||undefined));
      this.emit(handle,'event',{type:'summary_operation_end',id:summaryId,kind:'compaction',result});
    }catch(error){
      this.emit(handle,'event',{type:'summary_operation_end',id:summaryId,kind:'compaction',errorMessage:errorMessage(error)});
      throw error;
    }
    const snapshot=await this.snapshot(handle);
    return {snapshot,result:{tokensBefore:result.tokensBefore,estimatedTokensAfter:result.estimatedTokensAfter,
      cost:result.usage?.cost.total}};
  }

  async setAutoCompaction(projectId:string,sessionId:string,enabled:boolean){
    const handle=await this.ensureRuntime(projectId,sessionId);
    await handle.client.setAutoCompaction(enabled);
    return this.snapshot(handle);
  }

  async getContextProjection(projectId:string,sessionId:string){
    const handle=await this.ensureRuntime(projectId,sessionId);return handle.client.getContextProjection();
  }

  private onEvent(handle:RuntimeHandle,event:JsonEvent){
    const raw=event as unknown as Record<string,unknown>;
    if(raw.type==='revu_process_exit'){
      if(this.runtimes.get(handle.sessionId)!==handle)return;
      const draft=this.draft?.id===handle.sessionId;
      if(draft){this.draft=undefined;this.hiddenDrafts.delete(handle.sessionId);}
      this.fail(handle,raw.message??'Pi process exited.');
      void this.disposeRuntime(handle.sessionId);
      this.emit({projectId:handle.projectId,sessionId:draft?'':handle.sessionId},'rpc-disconnected',handle.error);
      return;
    }
    if(raw.type==='extension_ui_closed'){if(typeof raw.id==='string')handle.ui.remove(raw.id);return;}
    if(raw.type==='extension_ui_request'){
      if(raw.method==='notify'){this.emit(handle,'extension-notify',{message:String(raw.message??''),level:raw.notifyType==='error'?'error':raw.notifyType==='warning'?'warning':'info'});return;}
      const request=extensionRequest(raw);
      if(request)handle.ui.add(request);
      else if(['select','confirm','input','editor'].includes(String(raw.method))&&typeof raw.id==='string')void handle.client.respondExtensionUI({id:raw.id,cancelled:true}).catch(error=>this.fail(handle,error));
      else this.emit(handle,'warning',`Extension UI ${String(raw.method)} is not supported in Revu yet.`);
      return;
    }
    if(event.type==='queue_update')handle.queue={steering:[...event.steering],followUp:[...event.followUp]};
    if(event.type==='bash_execution_update'&&handle.bash?.status==='running'){
      handle.bash={...handle.bash,output:handle.bash.output+event.delta};this.emit(handle,'bash',handle.bash);
    }
    this.emit(handle,'event',event);
    if(event.type==='message_start'&&event.message.role==='user'){
      const {content,timestamp}=event.message;
      const text=typeof content==='string'?content:content.filter(part=>part.type==='text').map(part=>part.text).join(' ');
      this.noteUserInput(handle,text,timestamp);
    }
    if(event.type==='agent_start'){handle.status='running';this.emit(handle,'status','running');}
    if(event.type==='turn_end')void this.refreshUsage(handle);
    if(event.type==='compaction_start')handle.isCompacting=true;
    if(event.type==='compaction_end')handle.isCompacting=false;
    if(event.type==='compaction_start'||event.type==='compaction_end')this.updateIdleTimer(handle.sessionId);
    if(event.type==='agent_settled'){
      this.captureLiveQueue(handle);
      handle.status='idle';this.emit(handle,'status','idle');
      this.emit(handle,'sessions-changed');
      void this.refreshUsage(handle);
    }
  }

  private refreshUsage(handle:RuntimeHandle):Promise<void>{
    if(handle.usageRefresh){handle.usageRefreshPending=true;return handle.usageRefresh;}
    handle.usageRefresh=(async()=>{do{
      handle.usageRefreshPending=false;
      try{const stats=await handle.client.getSessionStats();if(this.runtimes.get(handle.sessionId)===handle)this.emit(handle,'usage',this.mapUsage(stats));}
      catch{}
    }while(handle.usageRefreshPending&&this.runtimes.get(handle.sessionId)===handle);})().finally(()=>{handle.usageRefresh=undefined;});
    return handle.usageRefresh;
  }

  private fail(handle:RuntimeHandle,error:unknown){
    if(this.runtimes.get(handle.sessionId)!==handle)return;
    handle.ui.clear();
    this.captureLiveQueue(handle);
    handle.status='error';handle.error=errorMessage(error);this.emit(handle,'error',handle.error);
  }

  private mapUsage(stats:Awaited<ReturnType<RpcClient['getSessionStats']>>):PiUsageStats{
    return {input:stats.tokens.input,output:stats.tokens.output,cacheRead:stats.tokens.cacheRead,
      cacheWrite:stats.tokens.cacheWrite,total:stats.tokens.total,cost:stats.cost,
      runs:stats.userMessages,toolCalls:stats.toolCalls,
      cacheHitPercent:calculatePiCacheHitPercent(stats.tokens.input,stats.tokens.cacheRead,stats.tokens.cacheWrite),
      contextTokens:stats.contextUsage?.tokens,contextWindow:stats.contextUsage?.contextWindow,
      contextPercent:stats.contextUsage?.percent};
  }

  async renameSession(projectId:string,sessionId:string,name:string,scope:PiSessionScope='current'){
    const normalized=name.trim();if(!normalized)throw new Error('Session name is required.');
    if(isReservedPiSessionName(normalized))throw new Error('Names ending in (Fork), (Clone), or a numbered variant are reserved.');
    const runtime=this.runtimes.get(sessionId);
    await this.writeBranchEntry(sessionId,async()=>{
      if(runtime){await runtime.client.setSessionName(normalized);return;}
      const session=await this.findSession(projectId,sessionId,scope);
      const client=await this.createClient(session.cwd||this.project(projectId).root,session.path,false,projectId,false,sessionId);
      try{await client.start();await client.setSessionName(normalized);}
      finally{await client.stop().catch(()=>{});}
    });
    this.options.emit({sessionId,projectId,type:'sessions-changed'});
  }

  async getSessionDirectory(projectId:string){return (await this.sessionLocation(this.project(projectId).root)).dir;}

  async setSessionFolder(projectId:string,directory:string,copyExisting:boolean){
    this.project(projectId);const target=resolve(directory);const targetStats=await stat(target);
    if(!targetStats.isDirectory())throw new Error('The selected session folder is not a directory.');
    if([...this.runtimes.values()].some(item=>item.status==='starting'||item.status==='running'||item.status==='stopping'||item.isCompacting))
      throw new Error('Stop active responses before changing the session folder.');
    const sessions=copyExisting?await this.listedSessions(projectId,'all'):[];
    if(copyExisting)await this.disposeIdleRuntimes();
    const result=copyExisting?await copyPiSessions(sessions.map(session=>({path:session.path,parentSessionPath:session.parentSessionPath})),target):{copied:0,skipped:0};
    await writeFile(this.sessionFolderSettingsPath,JSON.stringify({sessionDir:target},null,2),'utf8');this.sessionFolder=target;
    this.historyFiles.clear();
    for(const runtime of this.runtimes.values())this.emit(runtime,'sessions-changed');
    return {path:target,...result};
  }

  async deleteSession(projectId:string,sessionId:string,scope:PiSessionScope='current'){
    const runtime=this.runtimes.get(sessionId);let path=runtime?.sessionPath;
    if(!path){try{path=(await this.findSession(projectId,sessionId,scope)).path;}catch{path=undefined;}}
    await this.disposeRuntime(sessionId);const queueKey=this.queueKey(projectId,sessionId);this.retainedQueues.delete(queueKey);this.retainedQueueRevisions.delete(queueKey);
    this.historyFiles.delete(queueKey);
    if(path){this.activityCache.delete(path);await shell.trashItem(path);}
    if(this.selectedSessionId===sessionId)this.selectedSessionId=null;
    this.options.emit({sessionId,projectId,type:'sessions-changed'});
  }

  async closeProject(projectId:string){
    this.abandonNew(projectId);
    for(const request of this.trustRequests.values())if(request.projectId===projectId)request.resolve(null);
    for(const request of this.cwdRequests.values())if(request.projectId===projectId)request.resolve(false);
    await Promise.all([...this.runtimes.values()].filter(item=>item.projectId===projectId).map(item=>this.disposeRuntime(item.sessionId)));
    for(const key of this.historyFiles.keys())if(key.startsWith(`${projectId}\u0000`))this.historyFiles.delete(key);
    for(const key of this.retainedQueues.keys())if(key.startsWith(`${projectId}\u0000`)){this.retainedQueues.delete(key);this.retainedQueueRevisions.delete(key);}
    for(const key of this.retainedQueueRevisions.keys())if(key.startsWith(`${projectId}\u0000`))this.retainedQueueRevisions.delete(key);
    this.activityCache.clear();
  }

  async listModels(projectId:string,sessionId?:string):Promise<PiModelSummary[]>{
    const client=sessionId?this.runtimes.get(sessionId)?.client:this.draft?.projectId===projectId?(await this.draft.ready).client:undefined;
    const models=client?await client.getAvailableModels():await this.withResourceClient(projectId,client=>client.getAvailableModels());
    return models.map(model=>({...model}));
  }

  async setModel(projectId:string,sessionId:string,provider:string,modelId:string){
    const handle=await this.ensureRuntime(projectId,sessionId);
    if(handle.ui.size)throw new Error('Answer the pending question first.');
    if(handle.status==='running'||handle.status==='stopping')throw new Error('Stop the session before changing models.');
    await this.writeBranchEntry(sessionId,()=>handle.client.setModel(provider,modelId));
    return this.snapshot(handle);
  }

  async setThinkingLevel(projectId:string,sessionId:string,level:PiThinkingLevel){
    const handle=await this.ensureRuntime(projectId,sessionId);
    if(handle.ui.size)throw new Error('Answer the pending question first.');
    if(handle.status==='running'||handle.status==='stopping')throw new Error('Stop the session before changing thinking level.');
    await this.writeBranchEntry(sessionId,()=>handle.client.setThinkingLevel(level));
    return this.snapshot(handle);
  }

  async getModelDefaults(projectId?:string):Promise<PiModelDefaults>{
    const cwd=projectId?this.project(projectId).root:process.cwd();const {SettingsManager}=await this.module();
    const projectTrusted=projectId?await this.ensureProjectTrust(cwd,projectId):false;
    const settings=SettingsManager.create(cwd,this.agentDir,{projectTrusted});
    return {provider:settings.getDefaultProvider(),modelId:settings.getDefaultModel(),
      modelThinkingLevels:settings.getAllModelThinkingLevels(),globalModelThinkingLevels:settings.getGlobalSettings().modelThinkingLevels??{},
      thinkingLevel:settings.getDefaultThinkingLevel()??'medium'};
  }

  async saveModelDefaults(provider:string,modelId:string,thinkingLevel:PiThinkingLevel){
    const {SettingsManager}=await this.module();const settings=SettingsManager.create(process.cwd(),this.agentDir);
    settings.setDefaultModelAndProvider(provider,modelId);settings.setDefaultThinkingLevel(thinkingLevel);await settings.flush();
    const errors=settings.drainErrors();if(errors.length)throw new Error(errors.map(item=>item.error.message).join('\n'));
  }

  async setModelThinkingDefault(projectId:string,sessionId:string|undefined,provider:string,modelId:string,level:PiThinkingLevel|null){
    this.project(projectId);
    if(!provider.trim()||!modelId.trim())throw new Error('Select a model.');
    if(level!==null){
      const models=await this.listModels(projectId,sessionId);
      if(!models.find(m=>m.provider===provider&&m.id===modelId)?.supportedThinkingLevels?.includes(level))throw new Error('Unsupported thinking level for this model.');
    }
    return this.queueSettingsWrite(async()=>{
      const settings=await this.chatSettings();
      if(level===null)settings.removeModelThinkingLevel(provider,modelId);else settings.setModelThinkingLevel(provider,modelId,level);
      await settings.flush();
      const errors=settings.drainErrors();
      if(errors.length)throw new Error(errors.map(item=>item.error.message).join('\n'));
      await this.reloadChatSettings();
      return this.getModelDefaults(projectId);
    });
  }

  private async chatSettings(projectId?:string){
    const {SettingsManager}=await this.module();
    const selected=this.selectedSessionId?this.runtimes.get(this.selectedSessionId):undefined;
    const trust=projectId?await this.getProjectTrust(projectId,selected?.projectId===projectId?selected.sessionId:undefined):undefined;
    const global=SettingsManager.create(process.cwd(),this.agentDir,{projectTrusted:false});
    const trusted=trust&&(trust.current??trust.saved?.decision??this.trustDecisions.get(this.trustKey(trust.cwd))??global.getDefaultProjectTrust()==='always');
    const settings=trust&&trusted?SettingsManager.create(trust.cwd,this.agentDir,{projectTrusted:true}):global;
    const errors=settings.drainErrors();
    if(errors.length)throw new Error(errors.map(item=>item.error.message).join('\n'));
    return settings;
  }
  async getPiChatSettings(projectId?:string):Promise<PiChatSettings>{
    const settings=await this.chatSettings(projectId);
    return {autoResizeImages:settings.getImageAutoResize(),blockImages:settings.getBlockImages(),
      enableSkillCommands:settings.getEnableSkillCommands(),steeringMode:settings.getSteeringMode(),followUpMode:settings.getFollowUpMode(),
      transport:settings.getTransport(),httpIdleTimeoutMs:settings.getHttpIdleTimeoutMs(),cacheWarming:settings.getCacheWarmingMode(),
      mermaid:settings.getMermaidRenderingMode(),showCacheMissNotices:settings.getSettings().showCacheMissNotices??true,
      defaultProjectTrust:settings.getDefaultProjectTrust(),doubleEscapeAction:settings.getDoubleEscapeAction(),treeFilterMode:settings.getTreeFilterMode(),
      anthropicExtraUsage:settings.getWarnings().anthropicExtraUsage!==false};
  }
  setPiChatSetting(change:PiChatSettingChange){
    return this.queueSettingsWrite(()=>this.savePiChatSetting(change));
  }
  private queueSettingsWrite<T>(operation:()=>Promise<T>){
    const write=this.chatSettingsWrite.then(operation);
    this.chatSettingsWrite=write.then(()=>{},()=>{});
    return write;
  }
  private async savePiChatSetting(change:PiChatSettingChange){
    const settings=await this.chatSettings();
    const {key,value}=change;
    if(key==='steeringMode'||key==='followUpMode'){
      if(value!=='all'&&value!=='one-at-a-time')throw new Error('Invalid queue mode.');
      if(key==='steeringMode')settings.setSteeringMode(value);else settings.setFollowUpMode(value);
    }else if(key==='transport'){
      if(!['sse','websocket','websocket-cached','auto'].includes(value))throw new Error('Invalid transport.');
      settings.setTransport(value);
    }else if(key==='httpIdleTimeoutMs'){
      if(![30000,60000,120000,300000,0].includes(value))throw new Error('Invalid HTTP idle timeout.');
      settings.setHttpIdleTimeoutMs(value);
    }else if(key==='cacheWarming'){
      if(!['off','streaming','idle'].includes(value))throw new Error('Invalid cache warming mode.');
      settings.setCacheWarmingMode(value);
    }else if(key==='defaultProjectTrust'){
      if(!['ask','always','never'].includes(value))throw new Error('Invalid default project trust.');
      settings.setDefaultProjectTrust(value);
    }else if(key==='doubleEscapeAction'){
      if(!['tree','fork','none'].includes(value))throw new Error('Invalid double-escape action.');
      settings.setDoubleEscapeAction(value);
    }else if(key==='treeFilterMode'){
      if(!['default','no-tools','user-only','labeled-only','all'].includes(value))throw new Error('Invalid tree filter mode.');
      settings.setTreeFilterMode(value);
    }else if(key==='mermaid'){
      if(!['off','final','streaming'].includes(value))throw new Error('Invalid Mermaid rendering mode.');
      settings.setMermaidRenderingMode(value);
    }else{
      if(typeof value!=='boolean')throw new Error('Expected a boolean Pi setting.');
      switch(key){
        case 'autoResizeImages':settings.setImageAutoResize(value);break;
        case 'blockImages':settings.setBlockImages(value);break;
        case 'enableSkillCommands':settings.setEnableSkillCommands(value);break;
        case 'showCacheMissNotices':settings.setShowCacheMissNotices(value);break;
        case 'anthropicExtraUsage':settings.setWarnings({...settings.getWarnings(),anthropicExtraUsage:value});break;
        default:throw new Error('Unknown Pi setting.');
      }
    }
    await settings.flush();
    const errors=settings.drainErrors();
    if(errors.length)throw new Error(errors.map(item=>item.error.message).join('\n'));
    const saved=await this.getPiChatSettings();
    try{await this.reloadChatSettings();}
    finally{this.options.emit({projectId:'',sessionId:'',type:'pi-settings-changed',payload:{key,settings:saved}});}
    return saved;
  }
  private async reloadChatSettings(){
    this.chatSettingsRevision++;
    const reloads=await Promise.allSettled([...this.runtimes.values()].filter(handle=>handle.status!=='starting').map(async handle=>{
      try{await handle.client.reloadSettings();}
      catch(error){if(this.runtimes.get(handle.sessionId)===handle)throw error;}
    }));
    const failure=reloads.find(result=>result.status==='rejected');
    if(failure)throw new Error(`Pi setting saved. Could not refresh an open session: ${String(failure.reason)}`);
  }

  async getCompactionConfiguration(projectId?:string){
    const cwd=projectId?this.project(projectId).root:process.cwd();const {SettingsManager}=await this.module();
    const projectTrusted=projectId?await this.ensureProjectTrust(cwd,projectId):false;
    return (SettingsManager.create(cwd,this.agentDir,{projectTrusted}) as unknown as CompactionSettingsManager).getCompactionConfiguration();
  }

  async saveCompactionConfiguration(configuration:PiCompactionConfiguration){
    const integer=(value:number,label:string)=>{if(!Number.isSafeInteger(value)||value<0)throw new Error(`${label} must be a non-negative integer.`);return value;};
    const modelOverrides:PiCompactionConfiguration['modelOverrides']={};
    for(const [key,value] of Object.entries(configuration.modelOverrides)){
      if(!key.trim()||!key.includes('/'))throw new Error('Model override keys must use provider/modelId.');const entry:{reserveTokens?:number;keepRecentTokens?:number}={};
      if(value.reserveTokens!==undefined)entry.reserveTokens=integer(value.reserveTokens,`${key} reserveTokens`);
      if(value.keepRecentTokens!==undefined)entry.keepRecentTokens=integer(value.keepRecentTokens,`${key} keepRecentTokens`);
      if(entry.reserveTokens!==undefined||entry.keepRecentTokens!==undefined)modelOverrides[key]=entry;
    }
    const normalized:PiCompactionConfiguration={enabled:!!configuration.enabled,
      reserveTokens:integer(configuration.reserveTokens,'reserveTokens'),keepRecentTokens:integer(configuration.keepRecentTokens,'keepRecentTokens'),modelOverrides};
    const {SettingsManager}=await this.module();const settings=SettingsManager.create(process.cwd(),this.agentDir) as unknown as CompactionSettingsManager;
    settings.setCompactionConfiguration(normalized);await settings.flush();const errors=settings.drainErrors();
    if(errors.length)throw new Error(errors.map(item=>item.error.message).join('\n'));
    await Promise.all([...this.runtimes.values()].map(handle=>handle.client.reloadSettings().catch(()=>{})));
  }

  private async trustModule(){
    return this.trustModulePromise??=import(pathToFileURL(join(dirname(this.cliPath()),'chunks','revu-trust.js')).href) as Promise<PiTrustModule>;
  }
  private trustKey(cwd:string){return resolve(cwd).toLocaleLowerCase();}
  async getProjectTrust(projectId:string,sessionId?:string):Promise<PiProjectTrust>{
    const cwd=this.project(projectId).root;const native=await this.trustModule();const store=new native.ProjectTrustStore(this.agentDir);
    const saved=store.getEntry(cwd);const options=native.getProjectTrustOptions(cwd);
    const handle=sessionId?this.runtimes.get(sessionId):undefined;
    if(handle&&handle.projectId!==projectId)throw new Error('Session does not belong to this project.');
    return {cwd,parentPath:options.length>2?options[1].savedPath:undefined,saved,
      current:handle?this.clientTrust.get(handle.client)??null:null,
      needsDecision:saved===null&&!this.trustDecisions.has(this.trustKey(cwd))&&native.hasTrustRequiringProjectResources(cwd)
        &&(await this.chatSettings()).getDefaultProjectTrust()==='ask'};
  }
  private ensureProjectTrust(cwd:string,projectId:string,background?:boolean):Promise<boolean>;
  private ensureProjectTrust(cwd:string,projectId:string,background:boolean,delegateAutomatic:true):Promise<boolean|undefined>;
  private async ensureProjectTrust(cwd:string,projectId:string,background=false,delegateAutomatic=false):Promise<boolean|undefined>{
    const key=this.trustKey(cwd);const native=await this.trustModule();const store=new native.ProjectTrustStore(this.agentDir);
    const decision=store.getEntry(cwd);if(decision)return decision.decision;
    const previous=this.trustDecisions.get(key);if(previous!==undefined)return previous;
    if(!native.hasTrustRequiringProjectResources(cwd))return true;
    const fallback=(await this.chatSettings()).getDefaultProjectTrust();
    if(fallback!=='ask')return delegateAutomatic?undefined:fallback==='always';
    if(background)throw new PreparationNeedsInput();
    const pending=this.trustPrompts.get(key);if(pending)return pending;
    const requestId=crypto.randomUUID();
    const waiting=new Promise<PiTrustChoice|null>(resolve=>this.trustRequests.set(requestId,{cwd,projectId,resolve}));
    const promise=waiting.then(async choice=>{
      if(choice!==null)await this.writeProjectTrust(cwd,choice);
      const trusted=choice!==null&&choice!=='untrust';this.trustDecisions.set(key,trusted);return trusted;
    }).finally(()=>{this.trustPrompts.delete(key);this.trustRequests.delete(requestId);});
    this.trustPrompts.set(key,promise);
    const options=native.getProjectTrustOptions(cwd);
    this.options.emit({projectId,sessionId:'',type:'trust-request',payload:{id:requestId,trust:{cwd,parentPath:options.length>2?options[1].savedPath:undefined,saved:null,current:null,needsDecision:true}}});
    return promise;
  }
  async respondProjectTrust(requestId:string,choice:PiTrustChoice|null){
    if(choice!==null&&!['trust','parent','untrust'].includes(choice))throw new Error('Invalid trust choice.');
    const request=this.trustRequests.get(requestId);if(!request)return;
    const completion=this.trustPrompts.get(this.trustKey(request.cwd));request.resolve(choice);await completion;
  }
  private async writeProjectTrust(cwd:string,choice:PiTrustChoice){
    const native=await this.trustModule();const options=native.getProjectTrustOptions(cwd);
    const option=choice==='parent'?(options.length>2?options[1]:undefined):choice==='trust'?options[0]:choice==='untrust'?options.at(-1):undefined;
    if(!option)throw new Error('Invalid trust choice.');
    new native.ProjectTrustStore(this.agentDir).setMany(option.updates);
  }
  async saveProjectTrust(projectId:string,choice:PiTrustChoice,sessionId?:string):Promise<PiTrustSaveResponse>{
    if(this.changingTrust||this.changingRuntime)throw new Error('Wait for the current resource operation to finish.');
    const cwd=this.project(projectId).root;const scope=this.trustKey(choice==='parent'?dirname(cwd):cwd);
    if(sessionId){const current=this.runtimes.get(sessionId);if(current&&current.projectId!==projectId)throw new Error('Session does not belong to this project.');}
    const affected=[...this.runtimes.values()].filter(handle=>{const key=this.trustKey(handle.cwd);return key===scope||key.startsWith(scope.endsWith('\\')?scope:scope+'\\');});
    const restarted:PiTrustSaveResponse['restarted']=[];this.changingTrust=true;this.updateIdleTimers();
    try{
    for(const handle of affected){
      if(handle.ui.size||!['idle','error'].includes(handle.status)||handle.isCompacting||handle.bash?.status==='running'||this.treeOperations.has(handle.sessionId)||this.resourceOperations.has(handle.sessionId))
        throw new Error('Wait for active project sessions to finish before changing trust.');
      const state=await handle.client.getState();if(handle.ui.size||state.isStreaming||state.isCompacting||!['idle','error'].includes(handle.status)||handle.bash)throw new Error('Wait for active project sessions to finish before changing trust.');
    }
    await this.writeProjectTrust(cwd,choice);
    for(const key of this.trustDecisions.keys())if(key===scope||key.startsWith(scope.endsWith('\\')?scope:scope+'\\'))this.trustDecisions.delete(key);
    for(const handle of affected){
      const previousId=handle.sessionId;const path=handle.sessionPath&&existsSync(handle.sessionPath)?handle.sessionPath:undefined;
      const state=await handle.client.getState();const retained=this.retainedQueue(handle.projectId,previousId);
      await this.disposeRuntime(previousId);
      const next=await this.startRuntime(handle.projectId,path?previousId:undefined,path,true);
      if(state.model&&state.model.provider!=='unknown'){
        const models=await next.client.getAvailableModels();
        if(models.some(model=>model.provider===state.model!.provider&&model.id===state.model!.id))await next.client.setModel(state.model.provider,state.model.id);
        else this.emit(next,'warning','The previous model is unavailable after changing project trust. Select a model to continue.');
      }
      await next.client.setThinkingLevel(state.thinkingLevel);
      await next.client.setAutoCompaction(state.autoCompactionEnabled);
      if(state.sessionName)await next.client.setSessionName(state.sessionName);
      if(previousId!==next.sessionId){this.retainedQueues.delete(this.queueKey(handle.projectId,previousId));this.retainedQueueRevisions.delete(this.queueKey(handle.projectId,previousId));}
      this.updateRetainedQueue(next,retained);
      if(this.selectedSessionId===previousId)this.selectedSessionId=next.sessionId;
      restarted.push({previousId,snapshot:await this.snapshot(next)});
    }
    const replacement=restarted.find(item=>item.previousId===sessionId);
    return {trust:await this.getProjectTrust(projectId,replacement?.snapshot.sessionId??sessionId),restarted};
    }finally{this.changingTrust=false;this.updateIdleTimers();for(const item of restarted)this.emit(item.snapshot,'resources-changed');}
  }
  private async withResourceClient<T>(projectId:string,read:(client:RpcClient)=>Promise<T>):Promise<T>{
    const operation=(async()=>{
      const client=await this.createClient(this.project(projectId).root,undefined,true,projectId);
      const dispose=client.onEvent(event=>{const raw=event as unknown as Record<string,unknown>;if(raw.type==='extension_ui_request'&&['select','confirm','input','editor'].includes(String(raw.method))&&typeof raw.id==='string')void client.respondExtensionUI({id:raw.id,cancelled:true}).catch(()=>{});});
      try{await client.start();return await read(client);}finally{dispose();await client.stop();}
    })();
    this.resourceLoads.add(operation);
    try{return await operation;}finally{this.resourceLoads.delete(operation);}
  }
  async getCommands(projectId:string,sessionId?:string):Promise<PiSlashCommand[]>{
    if(sessionId){const handle=await this.ensureRuntime(projectId,sessionId);return handle.client.getCommands();}
    if(this.draft?.projectId===projectId)return (await this.draft.ready).client.getCommands();
    return this.withResourceClient(projectId,client=>client.getCommands());
  }
  private async validateQueue(handle:RuntimeHandle,texts:string[]){
    if(!texts.length)return;const commands=await handle.client.getCommands();
    for(const text of texts){const warning=piQueueWarning(inputText(text),commands);if(warning)throw new Error(warning);}
  }
  async reloadResources(projectId:string,sessionId:string){
    const handle=await this.ensureRuntime(projectId,sessionId);
    if(handle.ui.size)throw new Error('Answer the pending question before reloading.');
    if(!['idle','error'].includes(handle.status)||handle.isCompacting||handle.bash?.status==='running'||this.treeOperations.has(sessionId))
      throw new Error('Wait for the session to finish before reloading.');
    this.resourceOperations.add(sessionId);
    this.updateIdleTimer(sessionId);
    try{await handle.client.reloadResources();return await this.snapshot(handle);}
    finally{this.resourceOperations.delete(sessionId);this.updateIdleTimer(sessionId);this.emit(handle,'resources-changed');}
  }
  private async disposeRuntime(sessionId:string){
    const handle=this.runtimes.get(sessionId);if(!handle)return;
    this.idleTimers.cancel(sessionId);this.runtimes.delete(sessionId);
    handle.ui.clear();handle.unsubscribe();await handle.client.stop().catch(()=>{});
  }
  private selectRuntime(id:string|null){
    this.selectionRevision++;
    this.selectedSessionId=id;
    const handle=id?this.runtimes.get(id):undefined;
    if(handle){
      this.idleTimers.cancel(handle.sessionId);
      handle.closedTab=false;
    }
    this.updateIdleTimers();
  }
  private updateIdleTimers(){
    for(const id of this.runtimes.keys())this.updateIdleTimer(id);
  }
  private updateIdleTimer(id:string){
    const handle=this.runtimes.get(id);
    if(!handle)return;
    const eligible=()=>this.runtimes.get(id)===handle&&(handle.closedTab||!this.retainedTabs.has(id))
      &&!this.hiddenDrafts.has(id)&&(handle.status==='idle'||(handle.status==='error'&&!!handle.closedTab))&&!handle.ui.size&&!handle.isCompacting&&handle.bash?.status!=='running'
      &&!this.treeOperations.has(id)&&!this.resourceOperations.has(id)&&!this.changingTrust&&!this.changingRuntime;
    if(handle.closedTab&&eligible()&&(!handle.sessionPath||!existsSync(handle.sessionPath)))return this.disposeRuntime(id);
    this.idleTimers.update(id,eligible,()=>void this.disposeRuntime(id));
  }
  private async disposeIdleRuntimes(){
    await Promise.all([...this.runtimes.values()].filter(item=>(item.status==='idle'||item.status==='error')&&!item.ui.size&&!item.isCompacting&&!this.treeOperations.has(item.sessionId))
      .map(item=>this.disposeRuntime(item.sessionId)));
  }
  async dispose(){for(const request of this.cwdRequests.values())request.resolve(false);for(const request of this.trustRequests.values())request.resolve(null);this.trustRequests.clear();await Promise.all([...this.runtimes.keys()].map(id=>this.disposeRuntime(id)));await Promise.all([...this.clients].map(client=>client.stop().catch(()=>{})));}
}
