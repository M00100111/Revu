import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import type {PiManager} from '../electron/piManager';
import type {PiRuntimeConfig,RevuPiEvent} from '../shared/piTypes';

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
