import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {PiProviderAuth} from '../electron/piProviderAuth';
import type {PiOAuthUpdate,PiProviderField} from '../shared/piTypes';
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

test('OAuth shares Pi credentials with API keys, supports prompt cancellation and never returns tokens',{skip:!existsSync(join(bundle,'index.js')),timeout:45000},async context=>{
  if(await runInPiNode(import.meta.url,40000))return;
  const {ModelRuntime,readStoredCredential}=await import(pathToFileURL(join(bundle,'index.js')).href);
  const dir=await mkdtemp(join(tmpdir(),'revu-provider-oauth-'));
  const authPath=join(dir,'auth.json');
  const createRuntime=():Promise<import('@earendil-works/pi-coding-agent').ModelRuntime>=>ModelRuntime.create({authPath,modelsPath:null,refreshOnCreate:false});
  const runtime=await createRuntime();
  const changes:string[]=[];
  const providerId='openai';
  const credential={type:'oauth' as const,access:'fixture-access',refresh:'fixture-refresh',expires:Date.now()+3600000,email:'test@example.com',plan:'Fixture'};
  const getDeviceId=()=>crypto.randomUUID();
  const options={getDeviceId,createRuntime};
  const read=(id:string)=>readStoredCredential(id,authPath);
  const auth=new PiProviderAuth(runtime,async id=>{changes.push(id);},read,options);
  context.after(async()=>{auth.dispose();await rm(dir,{recursive:true,force:true});});
  const providers=await auth.list('oauth');
  assert.deepEqual(providers.map(item=>item.id),runtime.getProviders().filter(item=>item.auth.oauth).map(item=>item.id));
  assert.equal(providers.length,9);
  assert.equal(providers.filter(provider=>runtime.getProvider(provider.id)?.auth.apiKey?.login).length,8);
  const updates:PiOAuthUpdate[]=[];
  const send=(update:PiOAuthUpdate)=>updates.push(structuredClone(update));
  const start=(id:string,replace=false)=>auth.oauth(providerId,{type:'start',id,replace},send);
  const key=(await auth.step(providerId,{type:'start'}))[0];
  await auth.step(providerId,{type:'continue',fieldId:key.id,value:'previous-key'});
  assert.equal((await auth.list('oauth')).find(item=>item.id===providerId)?.authType,'api_key');
  const method=runtime.getProvider(providerId)!.auth.oauth!;
  method.login=async()=>{throw new Error('fixture-access');};
  await assert.rejects(start('unconfirmed'));
  await assert.rejects(start('failed',true),/OAuth sign-in failed/);
  assert.equal(read(providerId).key,'previous-key');

  const waitForPrompt=(id:string)=>{
    let ready!:(field:PiProviderField)=>void;
    const prompt=new Promise<PiProviderField>(resolve=>{ready=resolve;});
    const done=auth.oauth(providerId,{type:'start',id,replace:true},update=>{
      send(update);
      if(update.event.type==='fields'&&update.event.fields.length)ready(update.event.fields[0]);
    });
    return {prompt,done};
  };
  method.login=async interaction=>{
    interaction.notify({type:'device_code',userCode:'ABCD',verificationUri:'https://example.com/device'});
    await interaction.prompt({type:'text',message:'Enterprise domain'});
    return credential;
  };
  const pending=waitForPrompt('device');
  const field=await pending.prompt;
  assert.ok(updates.some(({event})=>event.type==='authorization'&&event.code==='ABCD'));
  await assert.rejects(start('duplicate',true),/in progress/);
  await assert.rejects(auth.oauth(providerId,{type:'answer',id:'stale',fieldId:field.id,value:''},send),/no longer/);
  await auth.oauth(providerId,{type:'cancel',id:'device'},send);
  await assert.rejects(pending.done,/cancelled/);
  assert.equal(read(providerId).key,'previous-key');

  method.login=async(interaction,loginOptions)=>{
    assert.ok(loginOptions?.getDeviceId?.());
    interaction.notify({type:'auth_url',url:'https://example.com/authorize'});
    const input=await interaction.prompt({type:'manual_code',message:'Code'});
    assert.equal(input,'private-callback');
    interaction.notify({type:'progress',message:'Finishing…'});
    return credential;
  };
  const manual=waitForPrompt('manual');
  await auth.oauth(providerId,{type:'answer',id:'manual',fieldId:(await manual.prompt).id,value:'private-callback'},send);
  await manual.done;
  assert.equal(read(providerId).type,'oauth');
  assert.deepEqual(auth.details(providerId,'oauth'),[{label:'Account',value:'test@example.com'},{label:'Subscription',value:'Fixture'}]);
  assert.doesNotMatch(JSON.stringify([updates,await auth.list('oauth'),auth.details(providerId,'oauth')]),/fixture-access|fixture-refresh|private-callback/);
  await assert.rejects(auth.remove(providerId,'api_key'));

  const [draft]=await auth.step(providerId,{type:'start'});
  await assert.rejects(auth.step(providerId,{type:'continue',fieldId:draft.id,value:'new-key'}),/Confirm/);
  assert.equal(read(providerId).type,'oauth');
  await auth.step(providerId,{type:'continue',fieldId:draft.id,value:'new-key',replace:true});
  assert.equal(read(providerId).key,'new-key');
  await auth.step(providerId,{type:'start'});
  options.createRuntime=async()=>{
    const other=await createRuntime();
    other.getProvider(providerId)!.auth.oauth!.login=async interaction=>{
      const callback=new AbortController();
      const manual=interaction.prompt({type:'manual_code',message:'URL',signal:callback.signal});
      callback.abort();
      await assert.rejects(manual);
      return credential;
    };
    return other;
  };
  await start('callback',true);
  assert.equal(read(providerId).type,'oauth');
  assert.equal((await auth.list()).find(item=>item.id===providerId)?.inProgress,false);
  await auth.remove(providerId,'oauth');
  assert.equal(read(providerId),undefined);
  assert.equal(changes.length,5);
});
