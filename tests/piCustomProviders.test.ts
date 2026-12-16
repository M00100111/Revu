import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {getApiProviders} from '@earendil-works/pi-ai/compat';
import {PiCustomProviders} from '../electron/piCustomProviders';
import {customId,type CustomProvider} from '../shared/piCustom';
import {runInPiNode} from './piTestRuntime';

const bundle=resolve('.pi-runtime/app/bundle');
test('Custom providers update live Pi models, protect credentials and preserve unrelated configuration',
  {skip:!existsSync(join(bundle,'index.js')),timeout:60000},async context=>{
  if(await runInPiNode(import.meta.url,55000))return;
  const {ModelRuntime,RpcClient}:typeof import('@earendil-works/pi-coding-agent')=await import(pathToFileURL(join(bundle,'index.js')).href);
  const dir=await mkdtemp(join(tmpdir(),'revu-models-'));
  const authPath=join(dir,'auth.json');
  const path=join(dir,'models.json');
  const builtin={baseUrl:'https://proxy.example.com/v1',apiKey:'builtin-secret'};
  const original={$schema:'https://pi.dev/schemas/models.schema.json',providers:{deepseek:builtin}};
  await writeFile(path,JSON.stringify(original));
  const options={cwd:dir,cliPath:join(bundle,'cli.js'),
    launchCommand:process.platform==='win32'?resolve('.pi-runtime/node/node.exe'):process.execPath,
    args:['--no-approve','--no-session'],env:{PI_CODING_AGENT_DIR:dir,PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1'}};
  const client=new RpcClient(options) as InstanceType<typeof RpcClient>&{refreshProvider:(id:string)=>Promise<void>};
  context.after(async()=>{try{await client.stop();}finally{await rm(dir,{recursive:true,force:true});}});
  const runtime=await ModelRuntime.create({authPath,modelsPath:null,refreshOnCreate:false});
  const apis=getApiProviders().map(item=>item.api);
  const builtins=runtime.getProviders().map(({id,name})=>({id,name}));
  const store=new PiCustomProviders(dir,apis,builtins,async modelsPath=>{
    const current=await ModelRuntime.create({modelsPath,authPath,refreshOnCreate:false});
    assert.equal(current.getError(),undefined);
  },id=>client.refreshProvider(id));
  await client.start();
  const models=async()=>(await client.getAvailableModels()).filter(model=>model.provider==='demo');
  const read=async()=>JSON.parse(await readFile(path,'utf8'));
  const save=(provider:CustomProvider)=>store.apply({type:'save',provider});
  const draft:CustomProvider={id:'demo',name:'Example',api:'openai-completions',baseUrl:'https://example.com/v1',
    apiKey:'demo-fixture-1234',headers:[{name:'X-Access',value:'private-value'}],models:[{id:'chat-1'}]};
  assert.equal(customId('Demo!',['demo','demo-2']),'demo-3');
  assert.equal(customId('示例',[]),'provider');
  assert.deepEqual((await store.apply({type:'list'})).providers,[]);
  await assert.rejects(save({...draft,id:'deepseek'}),/reserved/);
  await assert.rejects(save({...draft,name:'DeepSeek'}),/already in use/);
  await assert.rejects(save({...draft,models:[{id:'same'},{id:'same'}]}),/unique/);
  await assert.rejects(save({...draft,headers:[...draft.headers,{name:'x-access',value:'duplicate'}]}),/unique/);
  await assert.rejects(save({...draft,api:'unknown'}),/API type/);
  await assert.rejects(save({...draft,models:[{id:'model',contextWindow:0}]}),/positive/);
  assert.deepEqual(await read(),original);
  assert.equal((await models()).length,0);
  const catalog=await save(draft);
  assert.deepEqual(catalog.apis,apis);
  assert.doesNotMatch(JSON.stringify(catalog),/fixture|private-value|builtin-secret/);
  const [saved]=catalog.providers;
  assert.equal(saved.keyPreview,'demo•••••••••1234');
  assert.equal((await models())[0].id,'chat-1');
  await assert.rejects(save(draft),/already in use/);
  await assert.rejects(store.fetchModels({...saved,baseUrl:'https://other.invalid'}),/Re-enter/);
  const edit={...saved,name:'Renamed',models:[{id:'chat-2',contextWindow:8000,reasoning:true}]};
  const [updated]=(await save(edit)).providers;
  assert.deepEqual((await models()).map(model=>[model.id,model.contextWindow,model.reasoning]),[['chat-2',8000,true]]);
  await assert.rejects(save(edit),/changed/);
  const config=await read();
  assert.deepEqual(config.providers.deepseek,builtin);
  assert.equal(config.providers.demo.apiKey,draft.apiKey);
  assert.deepEqual(config.providers.demo.headers,{'X-Access':'private-value'});
  await store.apply({type:'remove',id:'demo',revision:updated.revision!});
  assert.deepEqual(await models(),[]);
  assert.deepEqual(await read(),original);
});
