import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer,type ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {runInPiNode} from './piTestRuntime';

const bundle=resolve('.pi-runtime/app/bundle');
// Transparent 2400 × 20 PNG, wider than Pi's default image limit.
const wideImage='iVBORw0KGgoAAAANSUhEUgAACWAAAAAUCAYAAAAJZgZqAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAADRSURBVHhe7cExAQAAAMKg9U9tCF8gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAWw3uMgABKNNU+gAAAABJRU5ErkJggg==';

test('open Pi session applies image, skill and queue settings to model requests',{skip:!existsSync(join(bundle,'index.js')),timeout:60000},async t=>{
  if(await runInPiNode(import.meta.url,55000))return;
  const {RpcClient,SettingsManager}=await import(pathToFileURL(join(bundle,'index.js')).href);
  const dir=await mkdtemp(join(tmpdir(),'revu-pi-settings-'));
  const agentDir=join(dir,'agent');
  const skillDir=join(agentDir,'skills','fixture');
  await mkdir(skillDir,{recursive:true});
  await writeFile(join(skillDir,'SKILL.md'),'---\nname: fixture\ndescription: Fixture skill\n---\nexpand-hidden-skill-body\n');
  await writeFile(join(dir,'wide.png'),Buffer.from(wideImage,'base64'));
  const requests:Array<Array<{role:string;content:unknown}>>=[];
  let requestRead=false;
  let holdResponse:((response:ServerResponse)=>void)|undefined;
  const reply=(res:ServerResponse,read=false)=>{
    const delta=read?{role:'assistant',tool_calls:[{index:0,id:'read-'+requests.length,type:'function',function:{name:'read',arguments:'{"path":"wide.png"}'}}]}:{role:'assistant',content:'ok'};
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:read?'tool_calls':'stop'}])
      res.write('data: '+JSON.stringify({id:'fixture',model:'fixture',choices:[{index:0,...choice}],
        ...(choice.finish_reason&&{usage:{prompt_tokens:50000,completion_tokens:1,total_tokens:50001,prompt_tokens_details:{cached_tokens:requests.length===1?45000:0}}})})+'\n\n');
    res.end('data: [DONE]\n\n');
  };
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()).messages);
    if(holdResponse){holdResponse(res);holdResponse=undefined;return;}
    reply(res,requestRead);requestRead=false;
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr==='object');
  await writeFile(join(agentDir,'models.json'),JSON.stringify({providers:{fixture:{
    baseUrl:`http://127.0.0.1:${addr.port}/v1`,api:'openai-completions',apiKey:'fixture',
    models:[{id:'fixture',name:'Fixture',input:['text','image']},
      {id:'reasoner',name:'Reasoner',reasoning:true,thinkingLevelMap:{minimal:null,medium:null,max:'max'}}],
  }}}));
  const settings=SettingsManager.create(dir,agentDir);
  const client=new RpcClient({cwd:dir,cliPath:join(bundle,'cli.js'),launchCommand:process.platform==='win32'?resolve('.pi-runtime/node/node.exe'):process.execPath,
    args:['--no-approve','--session-dir',dir,'--provider','fixture','--model','fixture'],env:{PI_CODING_AGENT_DIR:agentDir,PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1',ANTHROPIC_API_KEY:'sk-ant-oat-test-fixture'}});
  t.after(async()=>{
    try{await client.stop();}
    finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});}
  });
  await client.start();
  const sync=async()=>{await settings.flush();assert.deepEqual(settings.drainErrors(),[]);await client.reloadSettings();};
  settings.setTransport('sse');settings.setHttpIdleTimeoutMs(30000);settings.setCacheWarmingMode('off');await sync();
  assert.equal((await client.getCacheWarmingInfo()).mode,'off');
  const models=await client.getAvailableModels();
  const fixture=models.find((m:{id:string})=>m.id==='fixture');
  assert.deepEqual(fixture.supportedThinkingLevels,['off']);
  assert.equal(fixture.resolvedThinkingLevels.medium,'off');
  const reasoner=models.find((m:{id:string})=>m.id==='reasoner');
  assert.deepEqual(reasoner.supportedThinkingLevels,['off','low','high','max']);
  assert.deepEqual(reasoner.resolvedThinkingLevels,{off:'off',minimal:'low',low:'low',medium:'high',high:'high',xhigh:'max',max:'max'});
  assert.equal(reasoner.thinkingLevelMap.medium,null);
  assert.equal(fixture.subscriptionWarning,undefined);
  const anthropic=models.find((m:{provider:string})=>m.provider==='anthropic');
  assert.match(anthropic.subscriptionWarning,/extra usage/);
  await client.setModel('anthropic',anthropic.id);
  const warning=(await client.getState()).subscriptionWarning;
  assert.equal(warning.text,anthropic.subscriptionWarning);
  assert.deepEqual((await client.getState()).subscriptionWarning,warning);
  settings.setWarnings({anthropicExtraUsage:false});await sync();
  assert.equal((await client.getState()).subscriptionWarning,undefined);
  await client.setModel('fixture','reasoner');
  await client.setThinkingLevel('medium');
  assert.equal((await client.getState()).thinkingLevel,reasoner.resolvedThinkingLevels.medium);
  await client.setThinkingLevel('low');
  settings.setDefaultThinkingLevel('low');settings.setModelThinkingLevel('fixture','reasoner','high');await sync();
  assert.equal((await client.getState()).thinkingLevel,'high');
  settings.removeModelThinkingLevel('fixture','reasoner');await sync();assert.equal((await client.getState()).thinkingLevel,'low');
  await client.setModel('fixture','fixture');
  const skill=async()=>(await client.getCommands()).find((cmd:{name:string})=>cmd.name==='skill:fixture');
  assert.equal((await skill()).hiddenFromMenu,false);
  const readImage=async()=>{
    requestRead=true;await client.promptAndWait('Read wide.png',undefined,10000);
    return requests.at(-1)!;
  };
  const resized=JSON.stringify(await readImage());
  const {entries}=await client.getEntries();
  assert.ok(entries.some((entry:{cacheMiss?:{missedTokens:number}})=>entry.cacheMiss?.missedTokens===50000));
  assert.match(resized,/original 2400x20, displayed at 2000x/);assert.match(resized,/data:image\//);
  settings.setImageAutoResize(false);await sync();
  const original=await readImage();
  assert.ok(JSON.stringify(original).includes(wideImage));
  settings.setBlockImages(true);settings.setEnableSkillCommands(false);await sync();
  assert.doesNotMatch(JSON.stringify(await readImage()),/data:image\//);
  assert.equal((await skill()).hiddenFromMenu,true);

  for(const mode of ['one-at-a-time','all']){
    const start=requests.length;
    const held=new Promise<ServerResponse>(resolve=>{holdResponse=resolve;});
    await client.prompt('Queue test '+mode);
    const res=await held;
    await client.steer('/skill:fixture steer-first-'+mode);
    await client.steer('steer-second-'+mode);
    await client.followUp('follow-first-'+mode);
    await client.followUp('follow-second-'+mode);
    settings.setSteeringMode(mode);settings.setFollowUpMode(mode);await sync();
    const idle=client.waitForIdle(12000);reply(res);await idle;
    const calls=requests.slice(start).map(messages=>JSON.stringify(messages));
    for(const kind of ['steer','follow']){
      const first=calls.findIndex(call=>call.includes(kind+'-first-'+mode));
      const second=calls.findIndex(call=>call.includes(kind+'-second-'+mode));
      assert.ok(first>0);assert.equal(second,mode==='all'?first:first+1);
    }
    assert.match(calls.at(-1)!,/expand-hidden-skill-body/);
  }
});
