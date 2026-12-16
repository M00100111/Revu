import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {PiAuthMethod,PiProviderAction,PiProviderDetail,PiProviderField,PiProviderStatus} from '../shared/piTypes';
import {OAuthProgress,useProviderOAuth} from './ProviderOAuth';
import CustomProviders from './CustomProviders';
import AgentSelect from './AgentSelect';
import {errorMessage} from './files';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';

const pendingInputs=new Map<string,{fieldId:number;value:string}>();
const replacementWarning='This will replace your existing credentials.';
type Method=PiAuthMethod|'custom';
const methods=[['api_key','API Key'],['oauth','OAuth'],['custom','Custom'],['local','Local']] as const;
let lastProvider='';

export interface ProvidersDialogProps {
  defaultProvider?:string;
  onClose:()=>void;
  onChanged:()=>void;
  notify:(level:'error'|'info',message:string)=>void;
}

function ProviderValue({value}:{value:string}){
  const parts=/^(.{4})(•+)(.{4})$/u.exec(value);
  return <div className="provider-value">{parts
    ?<><span>{parts[1]}</span><span className="provider-mask">{parts[2]}</span><span>{parts[3]}</span></>
    :value}</div>;
}

function ProviderField({field,value,disabled,onChange,onContinue}:{
  field:PiProviderField;value:string;disabled:boolean;onChange:(value:string)=>void;onContinue:()=>void;
}){
  const {prompt,info}=field;
  const label=prompt.type==='manual_code'?'Auth Code':prompt.type==='secret'&&/api key$/i.test(prompt.message)?'API Key':prompt.message.replace(/^(Enter|Select) /,'').replace(/:$/,'');
  return <>
    {info.map((item,index)=><div key={index} className="provider-info">
      {item.message}
      {item.links?.map(link=><button type="button" key={link.url} onClick={()=>void window.revu.openExternal(link.url)}>{link.label||link.url}</button>)}
    </div>)}
    <div className="provider-field">
      <span>{label}</span>
      {field.answer!==undefined
        ?<ProviderValue value={prompt.type==='select'?prompt.options.find(option=>option.id===value)?.label??value:value}/>
        :prompt.type==='select'
        ?<AgentSelect ariaLabel={label} value={value} disabled={disabled} placement="auto" placeholder="Select an option"
          groups={[{options:prompt.options.map(option=>({value:option.id,label:option.label,description:option.description}))}]} onChange={onChange}/>
        :<input aria-label={label} type={prompt.type==='secret'?'password':'text'} autoComplete="off" spellCheck={false} title={prompt.message}
          placeholder={prompt.placeholder??prompt.message} value={value} disabled={disabled} onChange={event=>onChange(event.target.value)}
          onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();onContinue();}}}/>}
    </div>
  </>;
}

export default function ProvidersDialog(props:ProvidersDialogProps){
  const [method,setMethod]=useState<Method>('api_key');
  const tabs=(locked:boolean)=><div className="model-setting-switch provider-methods" role="group" aria-label="Connection method">
    {methods.map(([id,name])=><button type="button" key={id} disabled={id==='local'||(method!==id&&locked)}
      aria-pressed={method===id} className={method===id?'active':''} onClick={()=>{if(id!=='local')setMethod(id);}}>{name}</button>)}
  </div>;
  return method==='custom'?<CustomProviders {...props} tabs={tabs} Value={ProviderValue}/>
    :<ProviderPanel key={method} method={method} tabs={tabs} {...props}/>;
}

function ProviderPanel({defaultProvider,onClose,onChanged,notify,method,tabs}:ProvidersDialogProps&{
  method:PiAuthMethod;tabs:(locked:boolean)=>React.ReactNode;
}){
  const isOAuth=method==='oauth';
  const panelWindow=usePanelWindow();
  const [providers,setProviders]=useState<PiProviderStatus[]>([]);
  const [providerId,setProviderId]=useState('');
  const [fields,setFields]=useState<PiProviderField[]>([]);
  const [details,setDetails]=useState<PiProviderDetail[]>([]);
  const [value,setValue]=useState('');
  const [busy,setBusy]=useState(true);
  const body=useRef<HTMLDivElement>(null);
  const selected=providers.find(item=>item.id===providerId);
  const current=fields.find(field=>field.answer===undefined);
  const conflict=!!selected?.authType&&selected.authType!==method;
  const sameMethod=selected?.authType===method;
  const oauth=useProviderOAuth(notify,next=>{setFields(next);setValue('');},()=>{
    pendingInputs.delete(providerId);
    onChanged();
    void run(async()=>{await Promise.all([fetchProviders(),showDetails(providerId)]);});
  });
  const authorizing=!!oauth.state;
  const configured=sameMethod&&!current&&!authorizing;
  const canContinue=!busy&&current&&(current.prompt.type==='text'||!!value.trim());
  const options=providers.map(item=>{
    const pending=isOAuth?authorizing&&item.id===providerId:item.inProgress||pendingInputs.has(item.id);
    const status=pending?'In Progress':!item.authType?undefined:item.authType===method?'Configured':isOAuth?'API Key':'OAuth';
    return {value:item.id,label:item.name,status};
  });

  const fetchProviders=async()=>{
    const response=await window.revu.agent.listProviders(method);
    if(!response.ok||!response.value)throw new Error(response.error||'Could not load providers.');
    setProviders(response.value);
    return response.value;
  };
  const run=async(operation:()=>Promise<void>)=>{
    setBusy(true);
    try{await operation();}
    catch(error){notify('error',errorMessage(error));}
    finally{setBusy(false);}
  };
  const showDetails=async(id:string)=>{
    const response=await window.revu.agent.providerDetails(id,method);
    if(!response.ok||!response.value)throw new Error(response.error||'Could not load provider details.');
    setDetails(response.value);
  };
  const advance=async(id:string,step:PiProviderAction)=>{
    const response=await window.revu.agent.providerForm(id,step);
    if(!response.ok||!response.value)throw new Error(response.error||'Could not configure the provider.');
    const nextFields=response.value;
    const next=nextFields.at(-1);
    const pending=pendingInputs.get(id);
    const resume=next&&pending?.fieldId===next.id;
    if(!resume)pendingInputs.delete(id);
    setValue(resume?pending.value:'');
    setFields(nextFields);
    if(!next){
      if(step.type!=='cancel')onChanged();
      await Promise.all([fetchProviders(),showDetails(id)]);
    }else{
      setDetails([]);
      setProviders(items=>items.map(item=>item.id===id?{...item,inProgress:item.authType===method||nextFields.length>1}:item));
    }
  };
  const select=async(item:PiProviderStatus)=>{
    lastProvider=item.id;
    setProviderId(item.id);
    setFields([]);
    setDetails([]);
    setValue('');
    if(!isOAuth&&(item.authType!==method||item.inProgress||pendingInputs.has(item.id)))await advance(item.id,{type:'start'});
    else if(item.authType===method)await showDetails(item.id);
  };
  useEffect(()=>{
    let cancelled=false;
    void run(async()=>{
      const items=await fetchProviders();
      const initial=items.find(item=>item.id===lastProvider)??items.find(item=>item.id===defaultProvider)??(isOAuth?items[0]:undefined);
      if(!cancelled&&initial)await select(initial);
    });
    return()=>{cancelled=true;};
  },[]);
  useLayoutEffect(()=>{
    if(busy||!body.current)return;
    body.current.scrollTop=body.current.scrollHeight;
    body.current.querySelector<HTMLElement>('.provider-field:last-child :is(input,button):enabled')?.focus({preventScroll:true});
  },[current?.id,busy,providerId]);
  const update=(input:string)=>{
    if(!current)return;
    if(!isOAuth){
      if(input)pendingInputs.set(providerId,{fieldId:current.id,value:input});
      else pendingInputs.delete(providerId);
    }
    setValue(input);
  };
  const proceed=()=>{
    if(!canContinue||!current)return;
    if(isOAuth){void run(()=>oauth.answer(current.id,value));return;}
    const replace=conflict&&fields.length===1;
    if(replace&&!panelWindow.confirm(replacementWarning))return;
    void run(()=>advance(providerId,{type:'continue',fieldId:current.id,value,replace}));
  };
  const signIn=()=>{
    if(!selected||authorizing||busy)return;
    if(conflict&&!panelWindow.confirm(replacementWarning))return;
    void oauth.start(providerId,conflict);
  };
  const remove=()=>{
    if(!selected?.removable||!panelWindow.confirm(isOAuth?`Sign out of ${selected.name}?`:`Remove saved credentials for ${selected.name}?`))return;
    void run(async()=>{
      const response=await window.revu.agent.removeProvider(providerId,method);
      if(!response.ok)throw new Error(response.error||'Could not remove credentials.');
      pendingInputs.delete(providerId);
      onChanged();
      const item=(await fetchProviders()).find(provider=>provider.id===providerId);
      if(item)await select(item);
    });
  };

  const close=()=>{if(!busy||authorizing){oauth.cancel();onClose();}};
  const continueButton=<button type="button" className="agent-primary" disabled={!canContinue} onClick={proceed}>Continue</button>;
  return <div className="agent-nested-backdrop provider-backdrop" role="presentation"
    onMouseDown={event=>{if(event.target===event.currentTarget)close();}}
    onKeyDown={event=>{if(event.key==='Escape'&&!event.currentTarget.querySelector('[aria-expanded="true"]'))close();}}>
    <section className="agent-modal provider-dialog" role="dialog" aria-modal="true" aria-label="Providers" aria-busy={busy}>
      <header><strong>Providers</strong><button type="button" className="agent-icon-button" aria-label="Close" disabled={busy&&!authorizing} onClick={close}><Icon name="close" size={15}/></button></header>
      <div className="model-section provider-body" ref={body}>
        {tabs(busy||authorizing)}
        <div className="provider-field"><span>Provider</span>
          <AgentSelect ariaLabel="Provider" placement="auto" showCheck={false} searchPlaceholder="Search providers" placeholder="Select provider"
            value={providerId} groups={[{options}]} disabled={busy||authorizing} onChange={id=>{
              const item=providers.find(provider=>provider.id===id);
              if(item)void run(()=>select(item));
            }}/>
        </div>
        {conflict&&<div className="provider-info provider-warning">{replacementWarning}</div>}
        {isOAuth&&!configured&&!authorizing&&selected&&<div className="provider-description">{selected.description}</div>}
        {oauth.state&&<OAuthProgress state={oauth.state} waiting={!current||current.prompt.type==='manual_code'} notify={notify}/>}
        {configured&&isOAuth&&!busy&&!details.length&&<div className="provider-description">Signed in</div>}
        {configured?details.map(({label,value},index)=><div className="provider-field" key={index}>
          <span>{label}</span><ProviderValue value={value}/>
        </div>)
          :fields.map(field=><ProviderField key={field.id} field={field} value={field.answer??value}
            disabled={busy||field.id!==current?.id} onChange={update} onContinue={proceed}/>)}
        {!selected&&!isOAuth&&<div className="provider-field"><span>API Key</span><input type="password" aria-label="API Key" placeholder="Enter API key" disabled/></div>}
      </div>
      <footer>
        {isOAuth?authorizing?<><button type="button" onClick={oauth.cancel}>Cancel</button>{current&&continueButton}</>
          :<>{configured&&<button type="button" className="provider-remove" disabled={busy||!selected?.removable} onClick={remove}>Sign Out</button>}
            <button type="button" className="agent-primary provider-sign-in" disabled={busy||!selected} onClick={signIn}>{configured?'Reauthorize':'Sign In'}</button></>
        :configured&&selected?<><button type="button" className="provider-remove" disabled={busy||!selected.removable}
          title={selected.removable?undefined:'No saved API key to remove. Credentials are managed externally.'} onClick={remove}>Remove</button>
          <button type="button" className="agent-primary" disabled={busy} onClick={()=>void run(()=>advance(providerId,{type:'start'}))}>Reconfigure</button></>
          :<><button type="button" className="provider-reset" disabled={busy||!selected} onClick={()=>void run(()=>advance(providerId,{type:'reset'}))}>Reset</button>
            {sameMethod&&<button type="button" disabled={busy} onClick={()=>void run(()=>advance(providerId,{type:'cancel'}))}>Cancel</button>}
            {continueButton}</>}
      </footer>
    </section>
  </div>;
}
