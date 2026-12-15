import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import type {PiManager} from '../electron/piManager';
import type {PiEntriesResponse,PiRuntimeConfig,PiSessionTreeResponse,RevuPiEvent} from '../shared/piTypes';

// Keep lifecycle tests independent of Electron, installed shells, and user data.
const bundle=await build({entryPoints:['electron/piManager.ts'],bundle:true,platform:'node',format:'esm',write:false,plugins:[{
  name:'runtime-fixtures',setup(build){
    build.onResolve({filter:/^(electron|\.\/piRuntime)$/},args=>({path:args.path,namespace:'fixture'}));
    build.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='electron'
      ?"export const app={getPath:()=>process.cwd(),getAppPath:()=>process.cwd()};export const safeStorage={};export const shell={};"
      :"export const runtimeInfo=async()=>({ready:false,error:'Test target unavailable'});export const directoryExists=(_config,path)=>path!=='missing',replaceSessionCwd=()=>{},runtimeLaunch=()=>{},sessionCwd=path=>path==='moved-session'?'missing':undefined,wslPath=()=>{};"}));
  },
}]});
const {PiManager:Manager}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text+'\n//# sourceURL=revu-pi-test.mjs').toString('base64')) as {PiManager:typeof PiManager};
function fixture(client:{start:()=>Promise<void>;stop:()=>Promise<void>;getAvailableModels?:()=>Promise<unknown[]>;getCommands?:()=>Promise<unknown[]>}){
  client=Object.assign({onEvent:()=>()=>{}},client);
  const manager=new Manager({resolveProject:id=>({id,root:process.cwd()}),emit:()=>{}});
  const internal=manager as unknown as {clients:Set<unknown>;createClient:()=>Promise<unknown>};
  const stop=client.stop;
  client.stop=async()=>{try{await stop();}finally{internal.clients.delete(client);}};
  internal.createClient=async()=>{internal.clients.add(client);return client;};
  return manager;
}

test('automatic project trust is a fallback and switching back to Ask prompts again',async()=>{
  let fallback='always',saved:null|{decision:boolean}=null,request='';
  const manager=new Manager({resolveProject:id=>({id,root:process.cwd()}),emit:event=>{if(event.type==='trust-request')request=(event.payload as {id:string}).id;}});
  Object.assign(manager,{trustModule:async()=>({ProjectTrustStore:class{getEntry(){return saved;}},
    hasTrustRequiringProjectResources:()=>true,getProjectTrustOptions:()=>[]}),chatSettings:async()=>({getDefaultProjectTrust:()=>fallback})});
  const resolveTrust=(manager as unknown as {ensureProjectTrust:(cwd:string,id:string,background?:boolean,delegate?:boolean)=>Promise<boolean|undefined>}).ensureProjectTrust.bind(manager);
  assert.equal(await resolveTrust(process.cwd(),'p'),true);
  assert.equal(await resolveTrust(process.cwd(),'p',true,true),undefined);
  fallback='never';assert.equal(await resolveTrust(process.cwd(),'p'),false);
  saved={decision:true};assert.equal(await resolveTrust(process.cwd(),'p',true,true),true);
  saved=null;fallback='ask';
  const pending=resolveTrust(process.cwd(),'p');await setImmediate();assert.ok(request);
  await manager.respondProjectTrust(request,null);assert.equal(await pending,false);
});

test('failed model discovery closes its temporary client and does not block later runtime switches',async()=>{
  let stopped=0;
  const manager=fixture({start:async()=>{throw new Error('Startup failed');},stop:async()=>{stopped++;}});
  await assert.rejects(manager.listModels('project'),/Startup failed/);
  assert.equal(stopped,1);
  await assert.rejects(manager.setRuntime({kind:'native'}),/Test target unavailable/);
});

test('runtime switching waits for command discovery to finish and close its temporary client',async()=>{
  let release!:()=>void;let started!:()=>void;let stopped=false;let switchFinished=false;
  const loading=new Promise<void>(resolve=>{release=resolve;});
  const entered=new Promise<void>(resolve=>{started=resolve;});
  const manager=fixture({start:async()=>{},stop:async()=>{stopped=true;},getCommands:async()=>{started();await loading;return [];}});
  const commands=manager.getCommands('project');await entered;
  const switching=assert.rejects(manager.setRuntime({kind:'native'}),/Test target unavailable/).then(()=>{switchFinished=true;});
  await setImmediate();assert.equal(switchFinished,false);assert.equal(stopped,false);
  release();await commands;await switching;assert.equal(stopped,true);
});

test('an RPC exit invalidates the session or pending draft, while a prompt failure keeps its connection',async t=>{
  const events:RevuPiEvent[]=[];
  const manager=new Manager({resolveProject:id=>({id,root:process.cwd()}),emit:event=>events.push(event)});
  t.after(()=>manager.dispose());
  const listeners:((event:unknown)=>void)[]=[];
  Object.assign(manager,{
    listedSessions:async()=>[{id:'saved',path:'saved.jsonl'}],
    createClient:async(_cwd:string,_path:string,_ephemeral:boolean,_projectId:string,_restart:boolean,sessionId:string)=>({
      start:async()=>{},stop:async()=>{},getState:async()=>({sessionId}),
      onEvent:(listener:(event:unknown)=>void)=>{listeners.push(listener);return ()=>{};},
      prompt:async()=>{throw new Error('Model rejected the request');},
    }),
  });
  await manager.prepareSession('project','saved');
  await assert.rejects(manager.prompt('project','saved','hello'),/Model rejected/);
  await manager.prepareSession('project','saved');
  assert.equal(listeners.length,1);
  assert.equal(events.some(event=>event.type==='rpc-disconnected'),false);
  const exit={type:'revu_process_exit',message:'Pi exited'};
  listeners[0](exit);
  await manager.prepareSession('project','saved');
  assert.equal(listeners.length,2);
  listeners[0](exit); // A late event from the previous client must not retire its replacement.
  await manager.prepareSession('project','saved');
  assert.equal(listeners.length,2);
  const draft=await manager.prepareNew('project');
  listeners[2](exit);
  assert.notEqual((await manager.prepareNew('project')).sessionId,draft.sessionId);
  assert.deepEqual(events.filter(event=>event.type==='rpc-disconnected').map(event=>[event.projectId,event.sessionId,event.payload]),
    [['project','saved','Pi exited'],['project','','Pi exited']]);
});

test('directory recovery reports the affected project and session',async()=>{
  let receive!:(event:RevuPiEvent)=>void;
  const reported=new Promise<RevuPiEvent>(resolve=>receive=resolve);
  const manager=new Manager({resolveProject:id=>({id,root:process.cwd()}),emit:receive});
  const recovery=(manager as unknown as {checkSessionCwd:(project:string,session:string,path:string,config:PiRuntimeConfig,cwd:string)=>Promise<unknown>})
    .checkSessionCwd('project','saved','moved-session',{kind:'native'},'present');
  const event=await reported;
  assert.deepEqual([event.type,event.projectId,event.sessionId],['cwd-request','project','saved']);
  await manager.respondSessionCwd((event.payload as {id:string}).id,true);
  assert.deepEqual(await recovery,{path:'moved-session',saved:'missing',current:'present'});
});

function treeFixture(){
  const events:RevuPiEvent[]=[];
  const manager=new Manager({resolveProject:id=>({id,root:process.cwd()}),emit:event=>events.push(event)});
  const calls:string[]=[];
  const state={sessionFile:fileURLToPath(import.meta.url),isStreaming:false,isCompacting:false,pendingMessageCount:0};
  const handle={sessionId:'session',projectId:'project',status:'idle',ui:{size:0},isCompacting:false,bash:undefined as {status:string}|undefined,
    client:{
      getState:async()=>state,
      clearQueue:async()=>{calls.push('clearQueue');return {steering:['queued'],followUp:[]};},
      abort:async()=>{calls.push('abort');state.isStreaming=false;},
      navigateTree:async(entryId:string)=>{calls.push(entryId);return {cancelled:false};},
      getTree:async():Promise<PiSessionTreeResponse>=>({tree:[],leafId:'target'}),
      getEntries:async(_since?:string):Promise<PiEntriesResponse>=>({entries:[],leafId:'target'}),
    }};
  Object.assign(manager,{ensureRuntime:async()=>handle,snapshot:async()=>({sessionId:handle.sessionId})});
  return {manager,handle,state,calls,events,quick:()=>manager.navigateSessionTree('project','session','target',false,undefined,'branch')};
}

test('Edit navigates to the exact message without following descendants or stopping active work',async()=>{
  const {manager,handle,state,calls}=treeFixture();
  const edit=()=>manager.navigateSessionTree('project','session','target',false,undefined,'edit');
  handle.client.getEntries=async since=>{
    assert.equal(since,undefined);
    return {entries:[{id:'child',parentId:'target',type:'message',timestamp:'2026-01-01T00:00:00Z'}],leafId:null};
  };
  state.isStreaming=true;
  await assert.rejects(edit(),/finish/);
  state.isStreaming=false;
  assert.equal((await edit()).entries?.entries[0].id,'child');
  assert.deepEqual(calls,['target']);
});

test('quick tree navigation refuses busy sessions without aborting, clearing input or changing the leaf',async()=>{
  const {quick,handle,state,calls}=treeFixture();
  for(const status of ['starting','running','stopping']){
    handle.status=status;await assert.rejects(quick(),/finish/);
  }
  handle.status='idle';handle.ui.size=1;await assert.rejects(quick(),/pending question/);handle.ui.size=0;
  handle.bash={status:'running'};await assert.rejects(quick(),/finish/);handle.bash=undefined;
  handle.isCompacting=true;await assert.rejects(quick(),/finish/);handle.isCompacting=false;
  state.isCompacting=true;await assert.rejects(quick(),/compaction/);state.isCompacting=false;
  state.isStreaming=true;await assert.rejects(quick(),/finish/);state.isStreaming=false;
  state.pendingMessageCount=1;await assert.rejects(quick(),/finish/);state.pendingMessageCount=0;
  handle.client.getState=async()=>{await setImmediate();handle.status='running';return state;};
  await assert.rejects(quick(),/finish/);
  assert.deepEqual(calls,[]);
});

test('an idle-only branch switch rejects concurrent writes and releases the guard on success or failure',async()=>{
  const {manager,quick,handle,calls}=treeFixture();
  let release!:()=>void,entered!:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve;});
  const navigating=new Promise<void>(resolve=>{entered=resolve;});
  handle.client.navigateTree=async entryId=>{calls.push(entryId);entered();await waiting;return {cancelled:false};};
  const first=quick();await navigating;
  await assert.rejects(quick(),/already in progress/);
  await assert.rejects(manager.prompt('project','session','hello'),/branch switch/);
  await assert.rejects(manager.bash('project','session','pwd',false),/branch switch/);
  await assert.rejects(manager.compact('project','session'),/branch switch/);
  await assert.rejects(manager.setModel('project','session','provider','model'),/branch switch/);
  release();assert.equal((await first).leafId,'target');
  handle.client.navigateTree=async()=>{throw new Error('Navigation rejected');};
  await assert.rejects(quick(),/Navigation rejected/);
  handle.client.navigateTree=async id=>{calls.push(id);return {cancelled:true};};
  assert.equal((await quick()).cancelled,true);
  assert.deepEqual(calls,['target','target']);
});

test('an incoming quick switch leaves an already submitted compaction untouched before Pi announces it',async()=>{
  const {manager,quick,handle,calls}=treeFixture();
  let started!:()=>void,finish!:()=>void;
  const compacting=new Promise<void>(resolve=>{started=resolve;});
  const allowed=new Promise<void>(resolve=>{finish=resolve;});
  Object.assign(handle.client,{compact:async()=>{started();await allowed;return {tokensBefore:10};}});
  const compaction=manager.compact('project','session');await compacting;
  await assert.rejects(quick(),/finish/);assert.deepEqual(calls,[]);
  finish();await compaction;assert.equal((await quick()).cancelled,false);
});

test('quick switching follows appended first children without crossing to newer sibling branches',async()=>{
  const {quick,handle,calls,state}=treeFixture();
  const appended:PiEntriesResponse={leafId:'other-reply',entries:[
    ['continuation','target','model_change'],['sibling','target','message'],['tip','continuation','label'],
    ['other-reply','sibling','message'],['other-child','continuation','message'],
  ].map(([id,parentId,type])=>({id,parentId,type,timestamp:'2026-01-01T00:00:00Z'}))};
  const reads:(string|undefined)[]=[];
  handle.client.getEntries=async since=>{reads.push(since);return appended;};
  await quick();assert.deepEqual(calls,['tip']);assert.deepEqual(reads,['target',undefined]);
  handle.client.getEntries=async()=>{state.isStreaming=true;return appended;};
  await assert.rejects(quick(),/finish/);assert.deepEqual(calls,['tip']);
});

test('normal session-tree navigation still stops an active response and retains its queued input',async()=>{
  const {manager,handle,state,calls,events}=treeFixture();
  handle.status='running';state.isStreaming=true;
  handle.client.getEntries=async()=>assert.fail('normal navigation must not fetch entries');
  const result=await manager.navigateSessionTree('project','session','target',false);
  assert.equal('entries' in result,false);
  assert.deepEqual(calls,['clearQueue','abort','target']);
  assert.deepEqual(events.find(event=>event.type==='retained-queue')?.payload,{steering:['queued'],followUp:[]});
});

test('quick tree navigation returns the complete log even with no active leaf and keeps its lock until the read finishes',async()=>{
  const {quick,handle,manager}=treeFixture();
  const entries:PiEntriesResponse={entries:[
    {type:'message',id:'original',parentId:null,timestamp:'2026-01-01T00:00:00Z'},
    {type:'message',id:'alternative',parentId:null,timestamp:'2026-01-01T00:01:00Z'},
  ],leafId:null};
  let entered!:()=>void,finish!:()=>void;
  const reading=new Promise<void>(resolve=>{entered=resolve;});
  const read=new Promise<void>(resolve=>{finish=resolve;});
  handle.client.getTree=async()=>({tree:entries.entries.map(entry=>({entry,children:[]})),leafId:null});
  handle.client.getEntries=async(...args)=>{
    if(args.length){assert.deepEqual(args,['target']);return {entries:[],leafId:'target'};}
    entered();await read;return entries;
  };
  const switching=quick();await reading;
  await assert.rejects(quick(),/already in progress/);
  await assert.rejects(manager.prompt('project','session','new input'),/branch switch/);
  finish();const response=await switching;
  assert.equal(response.leafId,null);
  assert.deepEqual(response.entries,entries);
  handle.client.navigateTree=async()=>({cancelled:true});
  handle.client.getEntries=async since=>{assert.equal(since,'target','cancelled navigation must not fetch the full log');return {entries:[],leafId:'target'};};
  assert.equal('entries' in await quick(),false);
});

test('disk history renders the selected branch and compaction without starting Pi or altering legacy files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'revu-history-'));
  const path=join(dir,'session.jsonl');
  t.after(async()=>{await unlink(path);await rmdir(dir);});
  const manager=fixture({start:async()=>assert.fail('disk history started RPC'),stop:async()=>{}});
  const sessionModule=new URL('./core/session-manager.js',import.meta.resolve('@earendil-works/pi-coding-agent')).href;
  const pi=await import(sessionModule);
  Object.assign(manager,{module:async()=>pi,listedSessions:()=>pi.SessionManager.list(dir,dir)});
  const timestamp='2026-01-01T00:00:00.000Z';
  const header={type:'session',version:3,id:'chat',timestamp,cwd:dir};
  const message=(id:string,parentId:string|null,content:string)=>({type:'message',id,parentId,timestamp,message:{role:'user',content,timestamp:1}});
  const records=[header,message('a',null,'old'),message('b','a','other branch'),message('c','a','retained'),
    {type:'compaction',id:'d',parentId:'c',timestamp,summary:'checkpoint',firstKeptEntryId:'c',tokensBefore:200},
    message('e','d','latest')];
  await writeFile(path,records.map(record=>JSON.stringify(record)).join('\n'));
  const history=await manager.readSessionHistory('project','chat',{path,cwd:dir});
  assert.deepEqual(history?.entries.entries.map(entry=>entry.id),['a','b','c','d','e']);
  assert.equal(history?.entries.leafId,'e');
  assert.deepEqual(history?.snapshot.messages.map(message=>(message as {role:string}).role),['compactionSummary','user','user']);
  assert.deepEqual(history?.snapshot.messages.slice(1).map(message=>(message as {content:string}).content),['retained','latest']);
  const legacy=[{...header,version:1},{type:'message',timestamp,message:{role:'user',content:'legacy',timestamp:1}}].map(record=>JSON.stringify(record)).join('\n');
  await writeFile(path,legacy);
  assert.equal((await manager.listSessions('project')).sessions[0]?.runCount,1);
  assert.equal((await manager.searchSessions('project','legacy','recent'))[0]?.runCount,1);
  assert.equal(await readFile(path,'utf8'),legacy);
  const restored=await manager.readSessionHistory('project','chat');
  assert.deepEqual(restored?.entries,{entries:[],leafId:null});
  assert.deepEqual(restored?.snapshot.messages,[{role:'user',content:'legacy',timestamp:1}]);
  assert.equal(await readFile(path,'utf8'),legacy);
  await writeFile(path,JSON.stringify({...header,cwd:join(dir,'different-project')}));
  await assert.rejects(manager.prepareSession('project','chat'),/Session not found/);
  await assert.rejects(manager.readSessionHistory('project','chat'),/no longer matches/);
});
