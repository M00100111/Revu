import {useEffect,useState} from 'react';
import type {PiChatSettingChange,PiChatSettings} from '../shared/piTypes';
import BooleanSetting from './BooleanSetting';
import GitDialog from './GitDialog';

const switches=[
  ['autoResizeImages','Auto-resize images','Resize large images to 2000x2000 max for better model compatibility'],
  ['blockImages','Block images','Prevent images from being sent to LLM providers'],
  ['enableSkillCommands','Skill commands','Register skills as /skill:name commands'],
] as const;
const queues=[
  ['steeringMode','Steering mode','Enter while streaming queues steering messages.'],
  ['followUpMode','Follow-up mode','Alt+Enter queues follow-up messages until agent stops.'],
] as const;

function Choice<T extends string|number>({label,description,value,options,disabled,onChange,optionLabel}:{
  label:string;description:string;value:T;options:readonly T[];disabled:boolean;onChange:(value:T)=>void;optionLabel?:(option:T)=>string;
}){
  const timeoutLabels:Record<number,string>={0:'disabled',30000:'30 sec',60000:'1 min',120000:'2 min',300000:'5 min'};
  return <div className="setting-row setting-choice-row"><span><strong>{label}</strong><small>{description}</small></span>
    <div className="setting-options" role="group" aria-label={label}>{options.map(option=><button key={option} type="button"
      disabled={disabled} aria-pressed={value===option} className={value===option?'active':''} onClick={()=>onChange(option)}>
      {optionLabel?optionLabel(option):typeof option==='number'?timeoutLabels[option]:option}</button>)}</div></div>;
}

export default function PiSettings(){
  const [settings,setSettings]=useState<PiChatSettings>();
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [warningsOpen,setWarningsOpen]=useState(false);
  useEffect(()=>{
    let current=true;
    const unsubscribe=window.revu.agent.onEvent(event=>{
      if(event.type==='pi-settings-changed'){
        current=false;
        setSettings((event.payload as {settings:PiChatSettings}).settings);
      }
    });
    void window.revu.agent.getPiChatSettings().then(response=>{
      if(!current)return;
      if(response.ok)setSettings(response.value);
      else setError(response.error||'Could not load Pi settings.');
    }).catch(err=>{if(current)setError(String(err));});
    return ()=>{current=false;unsubscribe();};
  },[]);
  async function save(change:PiChatSettingChange){
    if(saving||settings?.[change.key]===change.value)return;
    setSaving(true);setError('');
    try{
      const response=await window.revu.agent.setPiChatSetting(change);
      if(!response.ok)throw new Error(response.error||'Could not save Pi setting.');
      setSettings(response.value);
    }catch(err){setError(err instanceof Error?err.message:String(err));}
    finally{setSaving(false);}
  }
  return <section className="chat-toolbar-settings" aria-label="Pi settings">
    <h2>Pi settings</h2>
    {!settings&&!error&&<span className="setting-value">Loading…</span>}
    {settings&&<>
      {switches.map(([key,label,description])=><BooleanSetting key={key} label={label} description={description}
        labels={['False','True']} value={settings[key]} disabled={saving} onChange={value=>void save({key,value})}/>)}
      {queues.map(([key,label,description])=><Choice key={key} label={label} disabled={saving} value={settings[key]} options={['one-at-a-time','all'] as const}
        description={description+" 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once."} onChange={value=>void save({key,value})}/>)}
      <Choice label="Transport" description="Preferred transport for providers that support multiple transports" disabled={saving}
        value={settings.transport} options={['sse','websocket','websocket-cached','auto'] as const} onChange={value=>void save({key:'transport',value})}/>
      <Choice label="HTTP idle timeout" description="Maximum idle gap while waiting for HTTP headers or body chunks. Disable for local models that pause longer than five minutes."
        disabled={saving} value={settings.httpIdleTimeoutMs} options={[30000,60000,120000,300000,0]} onChange={value=>void save({key:'httpIdleTimeoutMs',value})}/>
      <Choice label="Cache warming" description="off; streaming while the agent runs; idle also between runs while continuation stays profitable" disabled={saving}
        value={settings.cacheWarming} options={['off','streaming','idle'] as const} onChange={value=>void save({key:'cacheWarming',value})}/>
      <Choice label="Mermaid diagrams" description="Render Mermaid code blocks as Unicode diagrams" disabled={saving}
        value={settings.mermaid} options={['off','final','streaming'] as const} onChange={value=>void save({key:'mermaid',value})}/>
      <BooleanSetting label="Cache miss notices" description="Show transcript notices for cache costs and provider recovery diagnostics" disabled={saving}
        labels={['False','True']} value={settings.showCacheMissNotices} onChange={value=>void save({key:'showCacheMissNotices',value})}/>
      <Choice label="Default project trust" description="Fallback behavior when no extension or saved trust decision decides project trust" disabled={saving}
        value={settings.defaultProjectTrust} options={['ask','always','never'] as const} optionLabel={v=>({ask:'Ask',always:'Always trust',never:'Never trust'})[v]}
        onChange={value=>void save({key:'defaultProjectTrust',value})}/>
      <Choice label="Double-escape action" description="Action when pressing Escape twice with empty editor" disabled={saving}
        value={settings.doubleEscapeAction} options={['tree','fork','none'] as const} onChange={value=>void save({key:'doubleEscapeAction',value})}/>
      <Choice label="Tree filter mode" description="Default filter when opening /tree" disabled={saving}
        value={settings.treeFilterMode} options={['default','no-tools','user-only','labeled-only','all'] as const} onChange={value=>void save({key:'treeFilterMode',value})}/>
      <div className="setting-row"><span><strong>Warnings</strong><small>Enable or disable individual warnings</small></span>
        <button type="button" className="settings-action" aria-haspopup="dialog" onClick={()=>setWarningsOpen(true)}>Configure</button></div>
      {warningsOpen&&<GitDialog title="Warnings" size="form" onClose={()=>setWarningsOpen(false)}>
        <div className="warnings-dialog-body">
          <BooleanSetting label="Anthropic extra usage" description="Warn when Anthropic subscription auth may use paid extra usage"
            labels={['False','True']} disabled={saving} value={settings.anthropicExtraUsage} onChange={value=>void save({key:'anthropicExtraUsage',value})}/>
          {error&&<p className="command-dialog-error" role="alert">{error}</p>}
        </div>
      </GitDialog>}
    </>}
    {error&&<p className="command-dialog-error" role="alert">{error}</p>}
  </section>;
}
