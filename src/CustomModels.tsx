import {useEffect,useRef,useState,type ReactNode} from 'react';
import {costFields,type CustomModel,type CustomProvider} from '../shared/piCustom';
import {errorMessage} from './files';
import Icon from './Icon';

interface DialogProps {
  onClose:()=>void;
  onApply:(models:CustomModel[])=>void;
}

function Modal({title,children,action,disabled,onSubmit,onClose,error}:{
  title:string;children:ReactNode;action:string;disabled:boolean;onSubmit:()=>void;onClose:()=>void;error?:string;
}){
  return <div className="agent-nested-backdrop provider-backdrop custom-child" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}
    onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();onClose();}}}>
    <form role="dialog" aria-modal="true" aria-label={title} className="agent-modal provider-dialog" onSubmit={event=>{
      event.preventDefault();
      if(!disabled)onSubmit();
    }}>
      <header><strong>{title}</strong><button className="agent-icon-button" aria-label="Close" type="button"
        onClick={onClose}><Icon name="close" size={15}/></button></header>
      <div className="model-section provider-body">{children}</div>
      {error&&<div className="custom-error" role="alert">{error}</div>}
      <footer><button type="button" onClick={onClose}>Cancel</button>
        <button className="agent-primary" type="submit" disabled={disabled}>{action}</button></footer>
    </form>
  </div>;
}

export function FetchModels({provider,onApply,onClose}:DialogProps&{provider:CustomProvider}){
  const [ids,setIds]=useState<string[]>();
  const [error,setError]=useState('');
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState(new Set<string>());
  const request=useRef<ReturnType<typeof window.revu.agent.fetchProviderModels>|null>(null);
  useEffect(()=>{
    let closed=false;
    request.current??=window.revu.agent.fetchProviderModels(provider);
    void request.current.then(response=>{
      if(closed)return;
      if(!response.ok||!response.value)throw new Error(response.error||'Could not fetch models.');
      setIds(response.value);
    }).catch(cause=>{if(!closed)setError(errorMessage(cause));});
    return()=>{closed=true;};
  },[provider]);
  const added=new Set(provider.models.map(model=>model.id));
  const term=query.trim().toLowerCase();
  const visible=ids?.filter(id=>id.toLowerCase().includes(term))??[];
  const available=visible.filter(id=>!added.has(id));
  const all=available.length>0&&available.every(id=>selected.has(id));
  const toggle=(list:string[],checked:boolean)=>{
    const next=new Set(selected);
    for(const id of list)if(checked)next.add(id);else next.delete(id);
    setSelected(next);
  };
  return <Modal title="Fetch Models" action={'Add ('+selected.size+')'} disabled={!selected.size} error={error} onClose={onClose}
    onSubmit={()=>onApply([...provider.models,...[...selected].map(id=>({id}))])}>
    <input type="search" autoFocus placeholder="Search models..." aria-label="Search models" value={query}
      onChange={event=>setQuery(event.target.value)}/>
    <div className="custom-fetch-bar"><span>{selected.size} selected</span>
      <button type="button" disabled={!available.length} onClick={()=>toggle(available,!all)}>{all?'Deselect All':'Select All'}</button>
    </div>
    <div className="custom-results">
      {visible.map(id=><label key={id}><span title={id}>{id}</span>
        {added.has(id)?<small>Added</small>:<input type="checkbox" checked={selected.has(id)} onChange={event=>toggle([id],event.target.checked)}/>}
      </label>)}
      {!error&&!visible.length&&<div className="agent-empty" role="status">{!ids?'Fetching models…':ids.length?'No matches':'No models found'}</div>}
    </div>
  </Modal>;
}

function Switch({label,value,onChange}:{label:string;value:boolean;onChange:(value:boolean)=>void}){
  return <div className="provider-field"><span>{label}</span>
    <div className="model-setting-switch" role="group" aria-label={label}>
      {[true,false].map(option=><button type="button" key={String(option)} className={value===option?'active':''}
        aria-pressed={value===option} onClick={()=>onChange(option)}>{option?'On':'Off'}</button>)}
    </div>
  </div>;
}

const priceNames={input:'Input',output:'Output',cacheRead:'Cache Read',cacheWrite:'Cache Write'};

export function ModelEditor({models,index,onApply,onClose}:DialogProps&{models:CustomModel[];index:number}){
  const [model,setModel]=useState<CustomModel>(models[index]??{id:''});
  const [prices,setPrices]=useState(()=>costFields.map(key=>String(model.cost?.[key]??'')));
  const update=(patch:Partial<CustomModel>)=>setModel(previous=>({...previous,...patch}));
  const id=model.id.trim();
  const duplicate=models.some((entry,position)=>index!==position&&entry.id===id);
  const submit=()=>{
    const cost=prices.some(Boolean)?{input:Number(prices[0]),output:Number(prices[1]),cacheRead:Number(prices[2]),cacheWrite:Number(prices[3])}:undefined;
    const next={...model,id,name:model.name?.trim()||undefined,cost};
    onApply(index<0?[...models,next]:models.map((entry,position)=>position===index?next:entry));
  };
  return <Modal title={index<0?'Add Model':'Edit Model'} action={index<0?'Add':'Save'} disabled={!id||duplicate}
    error={duplicate?'This Model ID has already been added.':undefined} onClose={onClose} onSubmit={submit}>
    <label className="provider-field"><span>Model ID</span><input autoFocus value={model.id} spellCheck={false}
      onChange={event=>update({id:event.target.value})}/></label>
    <label className="provider-field"><span>Name</span><input value={model.name??''} placeholder={id||'Optional'}
      onChange={event=>update({name:event.target.value})}/></label>
    <details className="custom-fold">
      <summary><Icon name="right" size={12}/>Advanced</summary>
      <div className="custom-fields">
        <Switch label="Reasoning" value={!!model.reasoning} onChange={reasoning=>update({reasoning})}/>
        <Switch label="Image Input" value={!!model.input?.includes('image')} onChange={enabled=>update({input:enabled?['text','image']:['text']})}/>
        <label className="provider-field"><span>Context Window</span>
          <input type="number" min="1" step="1" placeholder="128000" value={model.contextWindow??''}
            onChange={event=>update({contextWindow:event.target.value?event.target.valueAsNumber:undefined})}/></label>
        <label className="provider-field"><span>Max Output Tokens</span>
          <input type="number" min="1" step="1" placeholder="16384" value={model.maxTokens??''}
            onChange={event=>update({maxTokens:event.target.value?event.target.valueAsNumber:undefined})}/></label>
        <details className="custom-fold">
          <summary><Icon name="right" size={12}/>Cost <small>USD per million tokens</small></summary>
          <div className="custom-fields">{costFields.map((key,position)=><label className="provider-field" key={key}>
            <span>{priceNames[key]}</span><input type="number" min="0" step="any" placeholder="0" value={prices[position]}
              onChange={event=>setPrices(prices.map((price,item)=>position===item?event.target.value:price))}/>
          </label>)}</div>
        </details>
      </div>
    </details>
  </Modal>;
}
