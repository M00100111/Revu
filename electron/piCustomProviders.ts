import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {validateHeaderName,validateHeaderValue} from 'node:http';
import {join} from 'node:path';
import {costFields,type CustomAction,type CustomCatalog,type CustomModel,type CustomProvider} from '../shared/piCustom';
import {masked} from './piProviderAuth';

interface StoredModel extends CustomModel {api?:string}
interface StoredProvider {
  name?:string;api?:string;apiKey?:string;baseUrl?:string;headers?:Record<string,string>;models?:StoredModel[];
}
type Providers=Record<string,StoredProvider>;
type Document={providers:Providers};
const revision=(entry:StoredProvider)=>createHash('sha256').update(JSON.stringify(entry)).digest('hex');
const same=(left:string,right:string)=>left.toLowerCase()===right.toLowerCase();
const stale='This provider has changed. Reopen Providers to reload it.';

function modelFields(model:CustomModel):CustomModel{
  const {id,name,reasoning,input,contextWindow,maxTokens,cost}=model;
  return {id,name,reasoning,input,contextWindow,maxTokens,cost:cost&&{
    input:cost.input,output:cost.output,cacheRead:cost.cacheRead,cacheWrite:cost.cacheWrite,
  }};
}

function preview(id:string,entry:StoredProvider):CustomProvider{
  return {
    revision:revision(entry),id,name:entry.name??id,api:entry.api??entry.models?.[0]?.api??'',baseUrl:entry.baseUrl??'',
    keyPreview:entry.apiKey?masked(entry.apiKey):undefined,
    headers:Object.keys(entry.headers??{}).map(name=>({name})),
    models:(entry.models??[]).map(model=>({...modelFields(model),sourceId:model.id})),
  };
}

function literal(input:string){
  return input.replace(/\$|^!/g,match=>'$'+match);
}

function forRequest(value:string){
  if(value.startsWith('!')||value.replace(/\$[!$]/g,'').includes('$'))
    throw new Error('Fetch Models needs literal credentials. You can still add models manually.');
  return value.replace(/\$([!$])/g,'$1');
}

function connection(draft:CustomProvider,old?:StoredProvider){
  const baseUrl=draft.baseUrl.trim();
  let url:URL;
  try{url=new URL(baseUrl);}catch{throw new Error('Enter a valid Base URL.');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash||url.search)
    throw new Error('Use an HTTP or HTTPS base URL without credentials, query or fragment.');
  const reuse=old?.baseUrl&&URL.parse(old.baseUrl)?.origin===url.origin;
  if(!reuse&&old&&((old.apiKey&&draft.apiKey===undefined)||draft.headers.some(header=>header.value===undefined)))
    throw new Error('Re-enter saved credentials before using a different server.');
  const apiKey=draft.apiKey===undefined?old?.apiKey:literal(draft.apiKey.trim());
  if(!apiKey&&(!old||old.apiKey||draft.apiKey!==undefined))throw new Error('Enter an API key.');
  const headers:Record<string,string>=Object.create(null);
  const names=new Set<string>();
  for(const header of draft.headers){
    const name=header.name.trim();
    const value=header.value===undefined?old?.headers?.[name]:literal(header.value.trim());
    if(!value)throw new Error('Enter a value for each header.');
    if(names.has(name.toLowerCase()))throw new Error('Header names must be unique.');
    try{validateHeaderName(name);validateHeaderValue(name,value);}catch{throw new Error('Invalid header name or value.');}
    names.add(name.toLowerCase());
    headers[name]=value;
  }
  return {baseUrl,apiKey,headers:names.size?headers:undefined};
}

function serialize(draft:CustomProvider,old:StoredProvider|undefined,catalog:CustomCatalog):StoredProvider{
  const name=draft.name.trim();
  if(!name)throw new Error('Enter a provider name.');
  if(!old&&!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(draft.id))throw new Error('Use letters, numbers, dots, underscores or hyphens for Provider ID.');
  if(!catalog.apis.includes(draft.api))throw new Error('Select a supported API type.');
  for(const item of [...catalog.reserved,...catalog.providers]){
    if(old&&item.id===draft.id)continue;
    if(same(item.id,draft.id))throw new Error('Provider ID is already in use.');
    if(same(item.name,name))throw new Error('Provider name is already in use.');
  }
  const settings=connection(draft,old);
  if(!draft.models.length)throw new Error('Add at least one model.');
  const ids=new Set<string>();
  const models=draft.models.map(item=>{
    const previous=old?.models?.find(model=>model.id===item.sourceId);
    const model=modelFields(item);
    model.id=model.id.trim();
    if(!model.id||ids.has(model.id))throw new Error('Each model needs a unique ID.');
    ids.add(model.id);
    if([model.contextWindow,model.maxTokens].some(value=>value!==undefined&&(!Number.isSafeInteger(value)||value<1)))
      throw new Error('Token limits must be positive integers.');
    if(model.cost&&costFields.some(field=>!Number.isFinite(model.cost![field])||model.cost![field]<0))
      throw new Error('Enter valid non-negative prices.');
    return {...previous,...model,cost:model.cost&&{...previous?.cost,...model.cost}};
  });
  return {...old,...settings,name,api:draft.api,models};
}

async function fetchIds(settings:ReturnType<typeof connection>){
  const key=settings.apiKey&&forRequest(settings.apiKey);
  const entries=Object.entries(settings.headers??{}).map(([name,value])=>[name,forRequest(value)]);
  let response:Response;
  try{
    const headers=new Headers();
    if(key)headers.set('Authorization','Bearer '+key);
    for(const [name,value] of entries)headers.set(name,value);
    response=await fetch(settings.baseUrl.replace(/\/+$/,'')+'/models',{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  }catch{throw new Error('Could not fetch models. Check the Base URL or add a model manually.');}
  if(!response.ok)throw new Error('Could not fetch models (HTTP '+response.status+').');
  const result=await response.json().catch(()=>null) as {data?:{id?:unknown}[]}|null;
  if(!Array.isArray(result?.data))throw new Error('Expected an OpenAI-compatible model list. Add models manually.');
  return [...new Set(result.data.flatMap(item=>typeof item?.id==='string'&&item.id.trim()?[item.id.trim()]:[]))];
}

export class PiCustomProviders {
  private readonly path:string;
  private writing=false;
  constructor(private readonly dir:string,private readonly apis:string[],private readonly reserved:CustomCatalog['reserved'],
    private readonly validate:(path:string)=>Promise<void>,private readonly changed:(id:string)=>Promise<void>){
    this.path=join(dir,'models.json');
  }
  private async read(){
    const source=await readFile(this.path,'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;return '{}';});
    try{
      const data=JSON.parse(source.replace(/^\uFEFF/,'')) as Document;
      if(!data||typeof data!=='object'||Array.isArray(data))throw new Error();
      data.providers??={};
      if(typeof data.providers!=='object'||Array.isArray(data.providers))throw new Error();
      return {data,source};
    }catch{throw new Error('Cannot read models.json. Check the JSON before editing providers.');}
  }
  private catalog(providers:Providers):CustomCatalog{
    return {apis:this.apis,reserved:this.reserved,providers:Object.entries(providers)
      .filter(([id])=>!this.reserved.some(item=>same(item.id,id))).map(([id,entry])=>preview(id,entry))};
  }
  private previous(providers:Providers,id:string,version?:string){
    if(this.reserved.some(item=>same(item.id,id)))throw new Error('This Provider ID is reserved by Pi.');
    const old=Object.hasOwn(providers,id)?providers[id]:undefined;
    if(old&&!version)throw new Error('Provider ID is already in use.');
    if(version!==(old&&revision(old)))throw new Error(stale);
    return old;
  }
  async fetchModels(draft:CustomProvider){
    const old=draft.revision?this.previous((await this.read()).data.providers,draft.id,draft.revision):undefined;
    return fetchIds(connection(draft,old));
  }
  async apply(action:CustomAction){
    if(action.type==='list')return this.catalog((await this.read()).data.providers);
    if(this.writing)throw new Error('Another provider change is being saved.');
    this.writing=true;
    const temp=this.path+'.'+randomUUID()+'.tmp';
    try{
      const {data,source}=await this.read();
      const {id,revision:version}=action.type==='save'?action.provider:action;
      const old=this.previous(data.providers,id,version);
      if(action.type==='save')data.providers[id]=serialize(action.provider,old,this.catalog(data.providers));
      else if(action.type==='remove'&&old)delete data.providers[id];
      else throw new Error(stale);
      await mkdir(this.dir,{recursive:true});
      await writeFile(temp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
      await this.validate(temp);
      if((await this.read()).source!==source)throw new Error(stale);
      await rename(temp,this.path);
      await this.changed(id);
      return this.catalog(data.providers);
    }finally{
      this.writing=false;
      await rm(temp,{force:true});
    }
  }
}
