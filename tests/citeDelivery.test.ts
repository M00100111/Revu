import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createServer,type ServerResponse} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import test from 'node:test';
import {decodeCitationMessage,isCitationType,packInput,referenceText,unpackInput,type DraftSelection} from '../shared/citations';

const bundle=resolve('.pi-runtime/app/bundle');
test('bundled Pi delivers mixed citation snapshots with their user, including steering, withdrawal, follow-up and session reload',{skip:!existsSync(join(bundle,'index.js')),timeout:45000},async()=>{
  const pinned=resolve('.pi-runtime/node/node.exe');if(process.platform==='win32'&&existsSync(pinned)&&resolve(process.execPath).toLowerCase()!==pinned.toLowerCase()){
    const env={...process.env};delete env.NODE_TEST_CONTEXT;
    try{await promisify(execFile)(pinned,['--import','tsx','--test',fileURLToPath(import.meta.url)],{env,windowsHide:true,timeout:40000});}
    catch(error){
      const child=error as {message:string;stdout?:string;stderr?:string};
      throw new Error([child.message,child.stdout,child.stderr].filter(Boolean).join('\n'),{cause:error});
    }
    return;
  }
  const {RpcClient}=await import(pathToFileURL(join(bundle,'index.js')).href);
  const dir=await mkdtemp(join(tmpdir(),'revu-cite-')),agentDir=join(dir,'agent');await mkdir(agentDir);
  const requests:string[]=[];let releaseFirst=()=>{};let firstArrived=()=>{};const first=new Promise<void>(resolve=>{firstArrived=resolve;});
  const finish=(response:ServerResponse)=>{response.writeHead(200,{'content-type':'text/event-stream'});for(const [delta,finish_reason] of [[{role:'assistant',content:'ok'},null],[{},'stop']])response.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n');response.end('data: [DONE]\n\n');};
  const server=createServer((request,response)=>{let body='';request.on('data',data=>{body+=data;});request.on('end',()=>{requests.push(body);if(requests.length===1){releaseFirst=()=>finish(response);firstArrived();}else finish(response);});});server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address==='object');
  const base={path:'price.ts',language:'typescript',startLine:2,endLine:2};
  const token=referenceText(base.path,base);
  const text='Review '+[token,token,token,token].join(' ');
  const makeWire=(code:string)=>{
    const offset=(index:number)=>7+(token.length+1)*index;
    const diff={...base,customType:'cite_diff' as const,kind:'modify' as const,reviewState:'rejected' as const,
      before:{text:'before '+code,startLine:2,lineCount:1},after:{text:'after '+code,startLine:2,lineCount:1}};
    const items:DraftSelection[]=[
      {...base,offset:offset(0),text:code,startColumn:3,endColumn:6},
      {...diff,offset:offset(1)},
      {...base,customType:'cite_conflict',offset:offset(2),current:{label:'HEAD',text:code==='follow_up_snapshot'?'  \r\n':'ours '+code},
        incoming:{label:'topic',text:'theirs '+code},...(code==='retained_snapshot'?{}:{
          base:{label:'ancestor',text:'base '+code},choice:'both' as const,result:code==='follow_up_snapshot'?'':'edited resolution '+code})},
      {...diff,offset:offset(3),kind:'add' as const,reviewState:'accepted' as const,
        before:{...diff.before,text:'',lineCount:0},after:{...diff.after,text:'later '+code}},
    ];
    return packInput(text,items);
  };
  await writeFile(join(agentDir,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:`http://127.0.0.1:${address.port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'fixture',name:'Fixture'}]}}}));
  const client=new RpcClient({cwd:dir,cliPath:join(bundle,'cli.js'),launchCommand:process.execPath,args:['--no-approve','--session-dir',dir,'--provider','fixture','--model','fixture'],env:{PI_CODING_AGENT_DIR:agentDir,PI_SKIP_VERSION_CHECK:'1',PI_OFFLINE:'1'}});
  const initial=makeWire('first_snapshot'),withdrawn=makeWire('removed_snapshot'),retained=makeWire('retained_snapshot'),followUp=makeWire('follow_up_snapshot');
  try{await client.start();await client.revuInput('prompt',unpackInput(initial),initial);await first;
    await client.revuInput('steer',unpackInput(withdrawn),withdrawn);await client.revuInput('steer',unpackInput(retained),retained);
    assert.equal(await client.withdrawInput('steering',0,retained),false);assert.equal(await client.withdrawInput('steering',0,withdrawn),true);assert.equal(await client.withdrawInput('steering',0,withdrawn),false);
    await client.revuInput('follow_up',unpackInput(followUp),followUp);
    const settled=client.waitForIdle(18000);releaseFirst();await settled;
    const check=async()=>{
      const {entries}=await client.getEntries();
      const hidden=entries.filter((entry:{customType?:string})=>isCitationType(entry.customType));
      assert.equal(hidden.length,9);
      for(const wire of [initial,retained,followUp]){
        const sent=unpackInput(wire)!;
        const user=entries.find((entry:{message?:{revuDeliveryId?:string}})=>entry.message?.revuDeliveryId===sent.deliveryId);
        assert.equal(user.message.content[0].text,text);
        const owned=hidden.filter((entry:{details:{deliveryId:string}})=>entry.details.deliveryId===sent.deliveryId);
        assert.deepEqual(owned.map((entry:{customType:string})=>entry.customType),['cite','cite_diff','cite_conflict']);
        for(const entry of owned){
          assert.equal(entry.details.userEntryId,user.id);assert.equal(entry.display,false);
          assert.ok(entry.content.every((part:{text:string})=>part.text.trim().length>0));
        }
        const restored:DraftSelection[]=owned.flatMap(decodeCitationMessage);
        assert.deepEqual(restored.sort((a,b)=>a.offset-b.offset),sent.selections);
      }
    };
    await check();
    for(const prefix of ['before ','after ','later ','ours ','base ','theirs ','edited resolution '])
      assert.ok(requests[0].includes(prefix+'first_snapshot'));
    assert.match(requests[0],/review: rejected/);assert.doesNotMatch(requests[0],/retained_snapshot/);
    assert.match(requests.at(-1)!,/retained_snapshot/);assert.match(requests.at(-1)!,/follow_up_snapshot/);
    assert.doesNotMatch(requests.join('\n'),/removed_snapshot|RevuInput/);
    const state=await client.getState();await client.switchSession(state.sessionFile);await check();
  }finally{releaseFirst=()=>{};await client.stop();server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});}
});
