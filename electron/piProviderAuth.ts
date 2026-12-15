import type {ModelRuntime,readStoredCredential} from '@earendil-works/pi-coding-agent';
import type {PiProviderAction,PiProviderDetail,PiProviderField,PiProviderStatus} from '../shared/piTypes';

type AuthRuntime=Pick<ModelRuntime,'getProviders'|'getProvider'|'listCredentials'|'checkAuth'|'login'|'logout'>;
type Interaction=Parameters<ModelRuntime['login']>[2];

function masked(value:string){
  if(value.length<=8||value.startsWith('!'))return '•'.repeat(value.length);
  return value.slice(0,4)+'•'.repeat(value.length-8)+value.slice(-4);
}

function displaySetting(name:string,value:string):PiProviderDetail{
  const suffix=name.match(/(?:^|_)(ACCOUNT_ID|GATEWAY_ID|PROJECT_ID|PROJECT|LOCATION|REGION|PROFILE|APPLICATION_CREDENTIALS)$/)?.[1];
  const label=(suffix??name).split('_').map(word=>word==='ID'?word:word.charAt(0)+word.slice(1).toLowerCase()).join(' ');
  if(suffix==='APPLICATION_CREDENTIALS')return {label:'Credentials File',value};
  return {label:label==='Project'?'Project ID':label,value:suffix?value:masked(value)};
}

class ProviderForm {
  private readonly controller=new AbortController();
  private readonly fields:PiProviderField[]=[];
  private info:PiProviderField['info']=[];
  private resume?:(value:string)=>void;
  private resolve!:(fields:PiProviderField[])=>void;
  private reject!:(error:unknown)=>void;
  current=this.waitForPrompt();

  constructor(readonly replacing:boolean,private readonly nextId:()=>number){}

  private waitForPrompt(){
    return new Promise<PiProviderField[]>((resolve,reject)=>{this.resolve=resolve;this.reject=reject;});
  }

  get inProgress(){return this.replacing||this.fields.length>1;}

  readonly interaction:Interaction={
    signal:this.controller.signal,
    notify:event=>{
      if(event.type==='info')this.info.push({message:event.message,links:event.links});
    },
    prompt:async({signal,...prompt})=>{
      if(prompt.type==='manual_code')throw new Error('This login method requires OAuth.');
      this.controller.signal.throwIfAborted();
      const field:PiProviderField={id:this.nextId(),prompt,info:this.info};
      this.info=[];
      this.fields.push(field);
      return new Promise<string>((resolve,reject)=>{
        const abort=()=>reject(new Error('Provider configuration cancelled.'));
        this.controller.signal.addEventListener('abort',abort,{once:true});
        this.resume=value=>{
          this.controller.signal.removeEventListener('abort',abort);
          field.answer=prompt.type==='secret'?masked(value):value;
          resolve(value);
        };
        this.resolve(this.fields.slice());
      });
    },
  };

  answer(fieldId:number,value:string){
    const field=this.fields.at(-1);
    if(!this.resume||!field||fieldId!==field.id)throw new Error('This configuration step is no longer active.');
    if(typeof value!=='string')throw new Error('Invalid provider input.');
    const prompt=field.prompt;
    if(prompt.type==='select'&&!prompt.options.some(option=>option.id===value))throw new Error('Select a valid option.');
    if(prompt.type==='secret'){
      value=value.trim();
      if(!value||value.startsWith('!'))throw new Error('Enter a credential, not an empty value or command.');
    }
    const resume=this.resume;
    this.resume=undefined;
    this.current=this.waitForPrompt();
    resume(value);
    return this.current;
  }

  cancel(){this.controller.abort();}
  complete(){this.resolve([]);}
  fail(error:unknown){this.reject(error);}
}

export class PiProviderAuth {
  private readonly forms=new Map<string,ProviderForm>();
  private fieldId=0;

  constructor(private readonly runtime:AuthRuntime,private readonly changed:(providerId:string)=>Promise<void>,
    private readonly readStored:(providerId:string)=>ReturnType<typeof readStoredCredential>){}

  details(providerId:string):PiProviderDetail[]{
    const method=this.runtime.getProvider(providerId)?.auth.apiKey;
    if(!method?.login)throw new Error('Unknown API key provider.');
    const saved=this.readStored(providerId);
    if(!saved||saved.type!=='api_key')return [{label:'Credentials',value:'Managed externally'}];
    const rows:PiProviderDetail[]=[];
    if(saved.key)rows.push({label:/token/i.test(method.name)?'Token':'API Key',value:masked(saved.key)});
    for(const [name,value] of Object.entries(saved.env??{})){
      if(typeof value==='string')rows.push(displaySetting(name,value));
    }
    return rows.length?rows:[{label:'Credentials',value:'Default credential chain'}];
  }

  async list():Promise<PiProviderStatus[]>{
    const stored=new Map((await this.runtime.listCredentials()).map(item=>[item.providerId,item.type]));
    const providers=this.runtime.getProviders().filter(provider=>provider.auth.apiKey?.login);
    return Promise.all(providers.map(async({id,name})=>{
      const configured=stored.has(id)||!!await this.runtime.checkAuth(id);
      return {id,name,configured,removable:stored.get(id)==='api_key',inProgress:!!this.forms.get(id)?.inProgress};
    }));
  }

  private async storedType(providerId:string){
    if(!this.runtime.getProvider(providerId)?.auth.apiKey?.login)throw new Error('Unknown API key provider.');
    const stored=(await this.runtime.listCredentials()).find(item=>item.providerId===providerId);
    if(stored&&stored.type!=='api_key')throw new Error('This provider has a different authentication method configured.');
    return stored?.type;
  }

  async step(providerId:string,step:PiProviderAction){
    if(step.type==='cancel'){
      this.cancel(providerId);
      return [];
    }
    if(step.type==='continue'){
      const form=this.forms.get(providerId);
      if(!form)throw new Error('Provider configuration has expired.');
      return form.answer(step.fieldId,step.value);
    }
    if(step.type!=='start'&&step.type!=='reset')throw new Error('Invalid provider action.');
    const replacing=!!await this.storedType(providerId)||!!await this.runtime.checkAuth(providerId);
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
      await this.runtime.login(providerId,'api_key',form.interaction);
      await this.changed(providerId);
      form.complete();
    }catch(error){form.fail(error);}
    finally{if(this.forms.get(providerId)===form)this.forms.delete(providerId);}
  }

  private cancel(providerId:string){
    this.forms.get(providerId)?.cancel();
    this.forms.delete(providerId);
  }

  async remove(providerId:string){
    if(!await this.storedType(providerId))throw new Error('No saved API key to remove.');
    this.cancel(providerId);
    await this.runtime.logout(providerId);
    await this.changed(providerId);
  }

  dispose(){
    for(const form of this.forms.values())form.cancel();
    this.forms.clear();
  }
}
