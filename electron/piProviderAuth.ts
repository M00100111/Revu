import type {ModelRuntime,readStoredCredential} from '@earendil-works/pi-coding-agent';
import type {PiAuthMethod,PiOAuthAction,PiOAuthEvent,PiOAuthUpdate,PiProviderAction,PiProviderDetail,PiProviderField,PiProviderStatus} from '../shared/piTypes';

type AuthRuntime=Pick<ModelRuntime,'getProviders'|'getProvider'|'listCredentials'|'checkAuth'|'login'|'logout'>;
type Interaction=Parameters<ModelRuntime['login']>[2];
type OAuthOptions={getDeviceId:()=>string;createRuntime:()=>Promise<AuthRuntime>};

export function masked(value:string){
  if(value.length<=8||value.startsWith('!'))return '•'.repeat(value.length);
  return value.slice(0,4)+'•'.repeat(value.length-8)+value.slice(-4);
}

function displaySetting(name:string,value:string):PiProviderDetail{
  const suffix=name.match(/(?:^|_)(ACCOUNT_ID|GATEWAY_ID|PROJECT_ID|PROJECT|LOCATION|REGION|PROFILE|APPLICATION_CREDENTIALS)$/)?.[1];
  const label=(suffix??name).split('_').map(word=>word==='ID'?word:word.charAt(0)+word.slice(1).toLowerCase()).join(' ');
  if(suffix==='APPLICATION_CREDENTIALS')return {label:'Credentials File',value};
  return {label:label==='Project'?'Project ID':label,value:suffix?value:masked(value)};
}

class ProviderPrompts {
  private readonly controller=new AbortController();
  private readonly fields:PiProviderField[]=[];
  private info:PiProviderField['info']=[];
  private resume?:(value:string)=>void;
  constructor(private readonly nextId:()=>number,private readonly publish:(event:PiOAuthEvent)=>void,private readonly oauth=false){}

  get started(){return this.fields.length>1;}
  get signal(){return this.controller.signal;}
  private update(){this.publish({type:'fields',fields:this.fields.slice()});}

  readonly interaction:Interaction={
    signal:this.controller.signal,
    notify:event=>{
      if(this.signal.aborted)return;
      if(!this.oauth){
        if(event.type==='info')this.info.push({message:event.message,links:event.links});
        return;
      }
      if(event.type==='info')this.publish({type:'info',message:event.message,links:event.links});
      else if(event.type==='progress')this.publish({type:'progress',message:event.message});
      else{
        const url=new URL(event.type==='device_code'?event.verificationUri:event.url);
        if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid sign-in URL.');
        this.publish(event.type==='device_code'
          ?{type:'authorization',url:url.href,code:event.userCode}
          :{type:'authorization',url:url.href,instructions:event.instructions});
      }
    },
    prompt:async({signal,...prompt})=>{
      const active=signal?AbortSignal.any([signal,this.signal]):this.signal;
      active.throwIfAborted();
      const field:PiProviderField={id:this.nextId(),prompt,info:this.info};
      this.info=[];
      this.fields.push(field);
      return new Promise<string>((resolve,reject)=>{
        const abort=()=>{
          this.resume=undefined;
          this.fields.pop();
          if(!this.signal.aborted)this.update();
          reject(new Error('Provider configuration cancelled.'));
        };
        active.addEventListener('abort',abort,{once:true});
        this.resume=value=>{
          active.removeEventListener('abort',abort);
          if(prompt.type==='manual_code')this.fields.pop();
          else field.answer=prompt.type==='secret'?masked(value):value;
          if(this.oauth)this.update();
          resolve(value);
        };
        this.update();
      });
    },
  };

  answer(fieldId:number,value:string){
    const field=this.fields.at(-1);
    if(!this.resume||!field||fieldId!==field.id)throw new Error('This configuration step is no longer active.');
    if(typeof value!=='string')throw new Error('Invalid provider input.');
    const prompt=field.prompt;
    if(prompt.type==='select'&&!prompt.options.some(option=>option.id===value))throw new Error('Select a valid option.');
    if(prompt.type==='manual_code'&&!value.trim())throw new Error('Enter the authorization code or redirect URL.');
    if(prompt.type==='secret'){
      value=value.trim();
      if(!value||value.startsWith('!'))throw new Error('Enter a credential, not an empty value or command.');
    }
    const resume=this.resume;
    this.resume=undefined;
    resume(value);
  }

  cancel(){this.controller.abort();}
}

class ProviderForm {
  readonly prompts:ProviderPrompts;
  private resolve!:(fields:PiProviderField[])=>void;
  private reject!:(error:unknown)=>void;
  current=this.waitForPrompt();
  confirmed=false;

  constructor(readonly replacing:boolean,nextId:()=>number){
    this.prompts=new ProviderPrompts(nextId,event=>{if(event.type==='fields')this.resolve(event.fields);});
  }
  private waitForPrompt(){
    return new Promise<PiProviderField[]>((resolve,reject)=>{this.resolve=resolve;this.reject=reject;});
  }
  get inProgress(){return this.replacing||this.prompts.started;}
  answer(fieldId:number,value:string){
    this.prompts.answer(fieldId,value);
    this.current=this.waitForPrompt();
    return this.current;
  }
  cancel(){this.prompts.cancel();}
  complete(){this.resolve([]);}
  fail(error:unknown){this.reject(error);}
}

export class PiProviderAuth {
  private readonly forms=new Map<string,ProviderForm>();
  private active?:{id:string;providerId:string;prompts:ProviderPrompts};
  private fieldId=0;

  constructor(private readonly runtime:AuthRuntime,private readonly changed:(providerId:string)=>Promise<void>,
    private readonly readStored:(providerId:string)=>ReturnType<typeof readStoredCredential>,
    private readonly oauthOptions?:OAuthOptions){}

  get builtins(){return this.runtime.getProviders().map(({id,name})=>({id,name}));}

  private provider(providerId:string,method:PiAuthMethod){
    const provider=this.runtime.getProvider(providerId);
    if(!provider||!(method==='oauth'?provider.auth.oauth:method==='api_key'&&provider.auth.apiKey?.login))
      throw new Error('Unknown provider or authentication method.');
    return provider;
  }

  details(providerId:string,type:PiAuthMethod='api_key'):PiProviderDetail[]{
    const provider=this.provider(providerId,type);
    const saved=this.readStored(providerId);
    const rows:PiProviderDetail[]=[];
    if(type==='oauth'){
      if(saved?.type==='oauth'){
        const account=saved.email??saved.accountName??saved.username??saved.accountId;
        const subscription=saved.subscription??saved.plan??saved.planType;
        if(typeof account==='string'&&account)rows.push({label:'Account',value:account});
        if(typeof subscription==='string'&&subscription)rows.push({label:'Subscription',value:subscription});
      }
      return rows;
    }
    if(!saved||saved.type!=='api_key')return [{label:'Credentials',value:'Managed externally'}];
    if(saved.key)rows.push({label:/token/i.test(provider.auth.apiKey!.name)?'Token':'API Key',value:masked(saved.key)});
    for(const [name,value] of Object.entries(saved.env??{})){
      if(typeof value==='string')rows.push(displaySetting(name,value));
    }
    return rows.length?rows:[{label:'Credentials',value:'Default credential chain'}];
  }

  async list(method:PiAuthMethod='api_key'):Promise<PiProviderStatus[]>{
    const stored=new Map((await this.runtime.listCredentials()).map(item=>[item.providerId,item.type]));
    const providers=this.runtime.getProviders().filter(provider=>method==='oauth'?provider.auth.oauth:provider.auth.apiKey?.login);
    return Promise.all(providers.map(async({id,name,auth})=>{
      const authType=stored.get(id)??(await this.runtime.checkAuth(id))?.type;
      return {id,name,authType,description:method==='oauth'?auth.oauth?.name:undefined,removable:stored.get(id)===method,
        inProgress:method==='oauth'?this.active?.providerId===id:!!this.forms.get(id)?.inProgress};
    }));
  }

  private async storedType(providerId:string){
    return (await this.runtime.listCredentials()).find(item=>item.providerId===providerId)?.type;
  }

  async step(providerId:string,step:PiProviderAction){
    this.provider(providerId,'api_key');
    if(this.active)throw new Error('Finish or cancel the current sign-in first.');
    if(step.type==='cancel'){
      this.cancel(providerId);
      return [];
    }
    if(step.type==='continue'){
      const form=this.forms.get(providerId);
      if(!form)throw new Error('Provider configuration has expired.');
      if(!form.confirmed&&await this.storedType(providerId)==='oauth'&&step.replace!==true)
        throw new Error('Confirm replacement of the existing credentials first.');
      const result=form.answer(step.fieldId,step.value);
      if(step.replace===true)form.confirmed=true;
      return result;
    }
    if(step.type!=='start'&&step.type!=='reset')throw new Error('Invalid provider action.');
    const replacing=(await this.storedType(providerId)??(await this.runtime.checkAuth(providerId))?.type)==='api_key';
    const previous=this.forms.get(providerId);
    if(previous&&step.type==='start')return previous.current;
    previous?.cancel();
    const form=new ProviderForm(replacing,()=>++this.fieldId);
    this.forms.set(providerId,form);
    void this.run(providerId,form);
    return form.current;
  }

  private async run(providerId:string,form:ProviderForm){
    try{
      await this.runtime.login(providerId,'api_key',form.prompts.interaction);
      await this.changed(providerId);
      form.complete();
    }catch(error){form.fail(error);}
    finally{if(this.forms.get(providerId)===form)this.forms.delete(providerId);}
  }

  private cancel(providerId:string){
    this.forms.get(providerId)?.cancel();
    this.forms.delete(providerId);
  }

  async oauth(providerId:string,step:PiOAuthAction,send:(update:PiOAuthUpdate)=>void){
    this.provider(providerId,'oauth');
    if(!step.id||typeof step.id!=='string')throw new Error('Missing sign-in ID.');
    if(step.type!=='start'){
      const active=this.active;
      if(!active||active.id!==step.id||active.providerId!==providerId){
        if(step.type==='cancel')return;
        throw new Error('This sign-in is no longer active.');
      }
      if(step.type==='cancel')active.prompts.cancel();
      else active.prompts.answer(step.fieldId,step.value);
      return;
    }
    if(this.active)throw new Error('A sign-in is already in progress.');
    const prompts=new ProviderPrompts(()=>++this.fieldId,event=>{
      if(this.active?.prompts===prompts&&!prompts.signal.aborted)send({id:step.id,event});
    },true);
    this.active={id:step.id,providerId,prompts};
    let timedOut=false;
    const timeout=setTimeout(()=>{timedOut=true;prompts.cancel();},10*60*1000);
    try{
      if(await this.storedType(providerId)==='api_key'&&step.replace!==true)
        throw new Error('Confirm replacement of the existing credentials first.');
      const runtime=this.forms.has(providerId)&&this.oauthOptions?await this.oauthOptions.createRuntime():this.runtime;
      prompts.signal.throwIfAborted();
      await runtime.login(providerId,'oauth',prompts.interaction,{getDeviceId:this.oauthOptions?.getDeviceId,agentName:'Revu'});
      this.cancel(providerId);
      await this.changed(providerId);
    }catch{
      if(timedOut)throw new Error('Sign-in timed out. Please try again.');
      if(!prompts.signal.aborted)throw new Error('OAuth sign-in failed. Please try again.');
      throw new Error('Sign-in cancelled.');
    }finally{
      clearTimeout(timeout);
      this.active=undefined;
      prompts.cancel();
    }
  }

  async remove(providerId:string,method:PiAuthMethod='api_key'){
    this.provider(providerId,method);
    if(this.active)throw new Error('Finish or cancel the current sign-in first.');
    if(await this.storedType(providerId)!==method)throw new Error('No matching saved credentials to remove.');
    this.cancel(providerId);
    await this.runtime.logout(providerId);
    await this.changed(providerId);
  }

  dispose(){
    this.active?.prompts.cancel();
    for(const form of this.forms.values())form.cancel();
    this.forms.clear();
  }
}
