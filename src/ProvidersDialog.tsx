import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {PiProviderAction,PiProviderDetail,PiProviderField,PiProviderStatus} from '../shared/piTypes';
import AgentSelect from './AgentSelect';
import {errorMessage} from './files';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';

const pendingInputs=new Map<string,{fieldId:number;value:string}>();
let lastProvider='';

interface ProvidersDialogProps {
  defaultProvider?:string;
  onClose:()=>void;
  onChanged:()=>void;
  notify:(level:'error',message:string)=>void;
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
  const label=prompt.type==='secret'&&/api key$/i.test(prompt.message)?'API Key':prompt.message.replace(/^(Enter|Select) /,'').replace(/:$/,'');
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
        :<input aria-label={label} type={prompt.type==='secret'?'password':'text'} autoComplete="off" spellCheck={false}
          placeholder={prompt.placeholder??prompt.message} value={value} disabled={disabled} onChange={event=>onChange(event.target.value)}
          onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();onContinue();}}}/>}
    </div>
  </>;
}

export default function ProvidersDialog({defaultProvider,onClose,onChanged,notify}:ProvidersDialogProps){
  const panelWindow=usePanelWindow();
  const [providers,setProviders]=useState<PiProviderStatus[]>([]);
  const [providerId,setProviderId]=useState('');
  const [fields,setFields]=useState<PiProviderField[]>([]);
  const [details,setDetails]=useState<PiProviderDetail[]>([]);
  const [value,setValue]=useState('');
  const [busy,setBusy]=useState(true);
  const body=useRef<HTMLDivElement>(null);
  const selected=providers.find(item=>item.id===providerId);
  const current=fields.at(-1);
  const configured=selected?.configured&&!current;
  const canContinue=!busy&&current&&(current.prompt.type==='text'||!!value.trim());
  const options=providers.map(item=>({
    value:item.id,label:item.name,
    status:item.inProgress||pendingInputs.has(item.id)?'In Progress':item.configured?'Configured':undefined,
  }));

  const fetchProviders=async()=>{
    const response=await window.revu.agent.listProviders();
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
    const response=await window.revu.agent.providerDetails(id);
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
      setProviders(items=>items.map(item=>item.id===id?{...item,inProgress:item.configured||nextFields.length>1}:item));
    }
  };
  const select=async(item:PiProviderStatus)=>{
    lastProvider=item.id;
    setProviderId(item.id);
    setFields([]);
    setDetails([]);
    setValue('');
    if(!item.configured||item.inProgress||pendingInputs.has(item.id))await advance(item.id,{type:'start'});
    else await showDetails(item.id);
  };
  useEffect(()=>{
    let cancelled=false;
    void run(async()=>{
      const items=await fetchProviders();
      const initial=items.find(item=>item.id===lastProvider)??items.find(item=>item.id===defaultProvider);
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
    if(input)pendingInputs.set(providerId,{fieldId:current.id,value:input});
    else pendingInputs.delete(providerId);
    setValue(input);
  };
  const proceed=()=>{
    if(canContinue&&current)void run(()=>advance(providerId,{type:'continue',fieldId:current.id,value}));
  };
  const remove=()=>{
    if(!selected?.removable||!panelWindow.confirm(`Remove saved credentials for ${selected.name}?`))return;
    void run(async()=>{
      const response=await window.revu.agent.removeApiKey(providerId);
      if(!response.ok)throw new Error(response.error||'Could not remove credentials.');
      pendingInputs.delete(providerId);
      onChanged();
      const item=(await fetchProviders()).find(provider=>provider.id===providerId);
      if(item)await select(item);
    });
  };

  return <div className="agent-nested-backdrop provider-backdrop" role="presentation"
    onMouseDown={event=>{if(!busy&&event.target===event.currentTarget)onClose();}}
    onKeyDown={event=>{if(!busy&&event.key==='Escape'&&!event.currentTarget.querySelector('[aria-expanded="true"]'))onClose();}}>
    <section className="agent-modal provider-dialog" role="dialog" aria-modal="true" aria-label="Providers" aria-busy={busy}>
      <header><strong>Providers</strong><button type="button" className="agent-icon-button" aria-label="Close" disabled={busy} onClick={onClose}><Icon name="close" size={15}/></button></header>
      <div className="model-section provider-body" ref={body}>
        <div className="model-setting-switch provider-methods" role="group" aria-label="Connection method">
          {['API Key','OAuth','Custom','Local'].map(method=><button type="button" key={method} disabled={method!=='API Key'}
            aria-pressed={method==='API Key'} className={method==='API Key'?'active':''}>{method}</button>)}
        </div>
        <div className="provider-field"><span>Provider</span>
          <AgentSelect ariaLabel="Provider" placement="auto" showCheck={false} searchPlaceholder="Search providers" placeholder="Select provider"
            value={providerId} groups={[{options}]} disabled={busy} onChange={id=>{
              const item=providers.find(provider=>provider.id===id);
              if(item)void run(()=>select(item));
            }}/>
        </div>
        {configured?details.map(({label,value},index)=><div className="provider-field" key={index}>
          <span>{label}</span><ProviderValue value={value}/>
        </div>)
          :fields.map(field=><ProviderField key={field.id} field={field} value={field.answer??value}
            disabled={busy||field.id!==current?.id} onChange={update} onContinue={proceed}/>)}
        {!selected&&<div className="provider-field"><span>API Key</span><input type="password" aria-label="API Key" placeholder="Enter API key" disabled/></div>}
      </div>
      <footer>
        {configured?<><button type="button" className="provider-remove" disabled={busy||!selected.removable}
          title={selected.removable?undefined:'No saved API key to remove. Credentials are managed externally.'} onClick={remove}>Remove</button>
          <button type="button" className="agent-primary" disabled={busy} onClick={()=>void run(()=>advance(providerId,{type:'start'}))}>Reconfigure</button></>
          :<><button type="button" className="provider-reset" disabled={busy||!selected} onClick={()=>void run(()=>advance(providerId,{type:'reset'}))}>Reset</button>
            {selected?.configured&&<button type="button" disabled={busy} onClick={()=>void run(()=>advance(providerId,{type:'cancel'}))}>Cancel</button>}
            <button type="button" className="agent-primary" disabled={!canContinue} onClick={proceed}>Continue</button></>}
      </footer>
    </section>
  </div>;
}
