import {useEffect,useState,type ComponentType,type ReactNode} from 'react';
import {customId,type CustomAction,type CustomCatalog,type CustomModel,type CustomProvider} from '../shared/piCustom';
import type {ProvidersDialogProps} from './ProvidersDialog';
import {FetchModels,ModelEditor} from './CustomModels';
import AgentSelect from './AgentSelect';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';
import {errorMessage} from './files';

interface Draft {provider:CustomProvider;manualId:boolean}
const drafts=new Map<string,Draft>();
let lastId='';

function apiName(api:string){
  const words:Record<string,string>={openai:'OpenAI',ai:'AI',pi:'Pi'};
  return api.split('-').map(word=>words[word]??word.charAt(0).toUpperCase()+word.slice(1)).join(' ');
}

function getDraft(catalog:CustomCatalog,id:string):Draft{
  const saved=catalog.providers.find(item=>item.id===id);
  const draft=drafts.get(id);
  if(draft&&draft.provider.revision===saved?.revision)return draft;
  drafts.delete(id);
  return {manualId:!!saved,provider:saved??{id:'',name:'',api:'openai-completions',baseUrl:'',apiKey:'',headers:[],models:[]}};
}

function Headers({headers,onChange}:{headers:CustomProvider['headers'];onChange:(headers:CustomProvider['headers'])=>void}){
  return <details className="custom-fold">
    <summary><Icon name="right" size={12}/>Headers ({headers.length})</summary>
    <div className="custom-headers">
      {headers.map((item,index)=>{
        const update=(next:typeof item)=>onChange(headers.map((entry,position)=>index===position?next:entry));
        return <div key={index}>
          <input aria-label={'Header name '+(index+1)} placeholder="Key" value={item.name} spellCheck={false}
            onChange={event=>update({name:event.target.value,value:item.value??''})}/>
          <input aria-label={'Header value '+(index+1)} placeholder={item.value===undefined?'Saved ····':'Value'} value={item.value??''}
            autoComplete="off" spellCheck={false} onChange={event=>update({...item,value:event.target.value})}/>
          <button type="button" className="agent-icon-button" aria-label={'Remove header '+(index+1)}
            onClick={()=>onChange(headers.filter((_,position)=>index!==position))}><Icon name="close" size={13}/></button>
        </div>;
      })}
      <div className="model-section-actions"><button type="button" className="secondary" aria-label="Add header"
        onClick={()=>onChange([...headers,{name:'',value:''}])}>+ Add</button></div>
    </div>
  </details>;
}

export default function CustomProviders({tabs,Value,onClose,onChanged,notify}:ProvidersDialogProps&{
  tabs:(locked:boolean)=>ReactNode;Value:ComponentType<{value:string}>;
}){
  const panel=usePanelWindow();
  const [catalog,setCatalog]=useState<CustomCatalog>();
  const [draft,setDraft]=useState<Draft>();
  const [selected,setSelected]=useState(lastId);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [dialog,setDialog]=useState<'fetch'|number>();
  const provider=draft?.provider;
  const select=(items:CustomCatalog,id:string)=>{
    lastId=id;
    setSelected(id);
    setDraft(getDraft(items,id));
    setError('');
  };
  useEffect(()=>{
    let closed=false;
    void window.revu.agent.customProviders({type:'list'}).then(response=>{
      if(closed)return;
      if(!response.ok||!response.value)throw new Error(response.error||'Could not load providers.');
      setCatalog(response.value);
      select(response.value,response.value.providers.some(item=>item.id===lastId)?lastId:'');
    }).catch(cause=>{if(!closed)setError(errorMessage(cause));});
    return()=>{closed=true;};
  },[]);
  const update=(patch:Partial<CustomProvider>,manualId=draft?.manualId??false)=>{
    if(!provider)return;
    const next={provider:{...provider,...patch},manualId};
    drafts.set(selected,next);
    setDraft(next);
    setError('');
  };
  const apply=async(step:CustomAction)=>{
    if(busy)return;
    setBusy(true);setError('');
    try{
      const response=await window.revu.agent.customProviders(step);
      if(!response.ok||!response.value)throw new Error(response.error||'Could not update providers.');
      drafts.delete(selected);
      setCatalog(response.value);
      select(response.value,step.type==='save'?step.provider.id:'');
      onChanged();
      notify('info',step.type==='save'?'Provider saved.':'Provider removed.');
    }catch(cause){setError(errorMessage(cause));}
    finally{setBusy(false);}
  };
  const reset=()=>{
    if(!catalog)return;
    drafts.delete(selected);
    select(catalog,selected);
  };
  const close=()=>{if(!busy&&dialog===undefined)onClose();};
  const setModels=(models:CustomModel[])=>{update({models});setDialog(undefined);};
  return <div className="agent-nested-backdrop provider-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)close();}}
    onKeyDown={event=>{if(event.key==='Escape'&&!event.currentTarget.querySelector('[aria-expanded="true"]')){event.stopPropagation();close();}}}>
    <section className="agent-modal provider-dialog custom-dialog" role="dialog" aria-modal="true" aria-label="Providers"
      inert={dialog!==undefined} aria-busy={busy||(!catalog&&!error)}>
      <header><strong>Providers</strong><button type="button" className="agent-icon-button" aria-label="Close" disabled={busy}
        onClick={close}><Icon name="close" size={15}/></button></header>
      <div className="model-section provider-body">
        {tabs(busy)}
        {catalog&&provider&&<fieldset className="custom-fields" disabled={busy} key={selected}>
          <div className="provider-field"><span>Provider</span>
            <AgentSelect ariaLabel="Provider" value={selected} placeholder="New Provider" placement="auto" showCheck={false}
              searchPlaceholder="Search providers" onChange={id=>select(catalog,id)} groups={[{options:[
                {value:'',label:'New Provider',status:drafts.has('')?'In Progress':undefined},
                ...catalog.providers.map(item=>({value:item.id,label:item.name,status:drafts.has(item.id)?'In Progress':undefined})),
              ]}]}/>
          </div>
          <label className="provider-field"><span>Provider Name</span>
            <input value={provider.name} onChange={event=>{
              const name=event.target.value;
              update({name,id:draft.manualId?provider.id:customId(name,[...catalog.reserved,...catalog.providers].map(item=>item.id))});
            }}/></label>
          <label className="provider-field"><span>Provider ID</span>
            <input value={provider.id} disabled={!!selected} spellCheck={false} onChange={event=>update({id:event.target.value},true)}/></label>
          <div className="provider-field"><span>API Type</span>
            <AgentSelect ariaLabel="API Type" placeholder="Select API type" value={provider.api} placement="auto" showCheck={false}
              groups={[{options:catalog.apis.map(api=>({value:api,label:apiName(api)}))}]} onChange={api=>update({api})}/>
          </div>
          <label className="provider-field"><span>Base URL</span>
            <input value={provider.baseUrl} placeholder="https://example.com/v1" spellCheck={false} onChange={event=>update({baseUrl:event.target.value})}/></label>
          <div className="provider-field"><span>API Key</span><div className="custom-key">
            {provider.keyPreview&&provider.apiKey===undefined
              ?<><Value value={provider.keyPreview}/><button type="button" onClick={()=>update({apiKey:''})}>Replace</button></>
              :<><input type="password" aria-label="API Key" autoComplete="off" value={provider.apiKey??''} placeholder="Enter API key"
                onChange={event=>update({apiKey:event.target.value})}/>
                {provider.keyPreview&&<button type="button" onClick={()=>update({apiKey:undefined})}>Cancel</button>}</>}
          </div></div>
          <Headers headers={provider.headers} onChange={headers=>update({headers})}/>
          <div className="custom-models-heading"><strong>Models ({provider.models.length})</strong>
            <div className="model-section-actions">
              <button type="button" className="secondary" disabled={!provider.baseUrl.trim()} onClick={()=>setDialog('fetch')}>Fetch Models</button>
              <button type="button" className="secondary" aria-label="Add model" onClick={()=>setDialog(-1)}>+ Add</button>
            </div>
          </div>
          {!!provider.models.length&&<div className="custom-model-list">
            {provider.models.map((model,index)=><div className="model-override-row" key={model.id}>
              <span className="model-override-model" title={model.id}>{model.name||model.id}</span>
              <button className="model-override-update" type="button" onClick={()=>setDialog(index)}>Edit</button>
              <button className="model-override-delete" aria-label={'Remove '+model.id} type="button"
                onClick={()=>setModels(provider.models.filter((_,position)=>index!==position))}><Icon name="close" size={13}/></button>
            </div>)}
          </div>}
        </fieldset>}
      </div>
      {error&&<div role="alert" className="custom-error">{error}</div>}
      <footer>
        {provider?.revision&&<button type="button" className="provider-remove" disabled={busy} onClick={()=>{
          if(provider.revision&&panel.confirm('Remove '+(catalog?.providers.find(item=>item.id===selected)?.name??selected)+' and its models?'))
            void apply({type:'remove',id:selected,revision:provider.revision});
        }}>Remove</button>}
        {drafts.has(selected)&&<button type="button" disabled={busy} onClick={reset}>Reset</button>}
        <button className="agent-primary" type="button" disabled={busy||!provider||!drafts.has(selected)}
          onClick={()=>provider&&void apply({type:'save',provider})}>Save</button>
      </footer>
    </section>
    {provider&&dialog==='fetch'&&<FetchModels provider={provider} onClose={()=>setDialog(undefined)} onApply={setModels}/>}
    {provider&&typeof dialog==='number'&&<ModelEditor models={provider.models} index={dialog} onClose={()=>setDialog(undefined)} onApply={setModels}/>}
  </div>;
}
