import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {PiProviderAuth} from '../electron/piProviderAuth';
import {runInPiNode} from './piTestRuntime';

const bundle=resolve('.pi-runtime/app/bundle');
test('Pi provider configuration uses native prompts and updates open RPC sessions',{skip:!existsSync(join(bundle,'index.js')),timeout:60000},async context=>{
  if(await runInPiNode(import.meta.url,55000))return;
  const {ModelRuntime,RpcClient,readStoredCredential}=await import(pathToFileURL(join(bundle,'index.js')).href);
  const dir=await mkdtemp(join(tmpdir(),'revu-pi-providers-'));
  const agentDir=join(dir,'agent');
  const authPath=join(agentDir,'auth.json');
  const runtime:import('@earendil-works/pi-coding-agent').ModelRuntime=await ModelRuntime.create({authPath,modelsPath:null,refreshOnCreate:false});
  const client=new RpcClient({cwd:dir,cliPath:join(bundle,'cli.js'),
    launchCommand:process.platform==='win32'?resolve('.pi-runtime/node/node.exe'):process.execPath,
    args:['--no-approve','--no-session'],env:{PI_CODING_AGENT_DIR:agentDir,PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1',DEEPSEEK_API_KEY:''}});
  const auth=new PiProviderAuth(runtime,id=>client.refreshProvider(id),id=>readStoredCredential(id,authPath));
  context.after(async()=>{
    auth.dispose();
    try{await client.stop();}
    finally{await rm(dir,{recursive:true,force:true});}
  });
  await client.start();
  const native=runtime.getProviders().filter(provider=>provider.auth.apiKey?.login);
  assert.deepEqual((await auth.list()).map(({id,name})=>({id,name})),native.map(({id,name})=>({id,name})));
  const start=(id:string)=>auth.step(id,{type:'start'});
  const answer=(id:string,fieldId:number,value:string)=>auth.step(id,{type:'continue',fieldId,value});
  const stored=async()=>JSON.parse(await readFile(authPath,'utf8'));
  const deepseekModels=async()=>(await client.getAvailableModels()).filter((model:{provider:string})=>model.provider==='deepseek');
  assert.equal((await deepseekModels()).length,0);
  await assert.rejects(start('not-a-provider'),/Unknown/);
  for(const provider of native){
    const fields=await start(provider.id);
    assert.equal(fields.length,1);
    assert.ok(['text','select','secret'].includes(fields[0].prompt.type));
    assert.deepEqual(structuredClone(fields),fields);
  }
  assert.deepEqual(await runtime.listCredentials(),[]);
  const [first]=await start('deepseek');
  assert.equal(first.prompt.type,'secret');
  await assert.rejects(answer('deepseek',first.id,'   '));
  assert.deepEqual(await answer('deepseek',first.id,'fixture-key'),[]);
  assert.equal((await stored()).deepseek.key,'fixture-key');
  assert.deepEqual(auth.details('deepseek'),[{label:'API Key',value:'fixt•••-key'}]);
  assert.equal((await deepseekModels())[0].providerName,runtime.getProvider('deepseek')?.name);
  const [replacement]=await start('deepseek');
  await assert.rejects(answer('deepseek',replacement.id,'!command'));
  assert.equal((await auth.list()).find(item=>item.id==='deepseek')?.inProgress,true);
  const [reset]=await auth.step('deepseek',{type:'reset'});
  await assert.rejects(answer('deepseek',replacement.id,'stale'),/no longer active/);
  await auth.step('deepseek',{type:'cancel'});
  assert.equal((await auth.list()).find(item=>item.id==='deepseek')?.inProgress,false);
  await assert.rejects(answer('deepseek',reset.id,'stale'),/expired/);
  assert.equal((await stored()).deepseek.key,'fixture-key');
  const [retry]=await start('deepseek');
  await answer('deepseek',retry.id,'second-key');
  assert.equal((await stored()).deepseek.key,'second-key');
  await auth.remove('deepseek');
  assert.equal((await stored()).deepseek,undefined);
  assert.equal((await deepseekModels()).length,0);

  const gateway='cloudflare-ai-gateway';
  const [key]=await start(gateway);
  const account=await answer(gateway,key.id,'temporary-secret');
  assert.equal(account[1].prompt.type,'text');
  assert.equal(account[0].answer,'temp••••••••cret');
  assert.ok(!JSON.stringify(account).includes('temporary-secret'));
  const [method]=await start('google-vertex');
  assert.equal(method.prompt.type,'select');
  await assert.rejects(answer('google-vertex',method.id,'invalid'),/valid option/);
  const project=await answer('google-vertex',method.id,'adc');
  assert.ok(project[1].info[0].links?.length);
  assert.equal((await auth.list()).find(item=>item.id===gateway)?.inProgress,true);
  assert.deepEqual(await start(gateway),account);
  const gatewayFields=await answer(gateway,account[1].id,'account');
  assert.equal((await stored())[gateway],undefined);
  await answer(gateway,gatewayFields[2].id,'gateway');
  const details=[{label:'API Key',value:'temp••••••••cret'},{label:'Account ID',value:'account'},{label:'Gateway ID',value:'gateway'}];
  assert.deepEqual(auth.details(gateway),details);
  const [newKey]=await start(gateway);
  await answer(gateway,newKey.id,'discarded-secret');
  await auth.step(gateway,{type:'cancel'});
  assert.deepEqual(auth.details(gateway),details);
  assert.deepEqual((await stored())[gateway],{type:'api_key',key:'temporary-secret',env:{CLOUDFLARE_ACCOUNT_ID:'account',CLOUDFLARE_GATEWAY_ID:'gateway'}});
  assert.equal((await stored())['google-vertex'],undefined);
  const [aws]=await start('amazon-bedrock');
  const confirmation=await answer('amazon-bedrock',aws.id,'credential-chain');
  assert.deepEqual(await answer('amazon-bedrock',confirmation[1].id,''),[]);
  assert.deepEqual((await stored())['amazon-bedrock'],{type:'api_key'});
  const preview=new PiProviderAuth(runtime,async()=>{},()=>({type:'api_key',key:'1234',env:{ACCESS_TOKEN:'hidden-value',UNKNOWN:'12345678'}}));
  assert.deepEqual(preview.details('deepseek').map(row=>row.value),['••••','hidd••••alue','••••••••']);
});
