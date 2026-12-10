import {useEffect,useState} from 'react';
import type {PiChatSettingChange,PiChatSettings} from '../shared/piTypes';
import BooleanSetting from './BooleanSetting';

const switches=[
  ['autoResizeImages','Auto-resize images','Resize large images to 2000x2000 max for better model compatibility'],
  ['blockImages','Block images','Prevent images from being sent to LLM providers'],
  ['enableSkillCommands','Skill commands','Register skills as /skill:name commands'],
] as const;
const queues=[
  ['steeringMode','Steering mode','Enter while streaming queues steering messages.'],
  ['followUpMode','Follow-up mode','Alt+Enter queues follow-up messages until agent stops.'],
] as const;

export default function PiSettings(){
  const [settings,setSettings]=useState<PiChatSettings>();
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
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
      {queues.map(([key,label,description])=><div key={key} className="setting-row">
        <span><strong>{label}</strong><small>{description} 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.</small></span>
        <div className="setting-options" role="group" aria-label={label}>
          {(['one-at-a-time','all'] as const).map(value=><button key={value} type="button" disabled={saving}
            aria-pressed={settings[key]===value} className={settings[key]===value?'active':''} onClick={()=>void save({key,value})}>{value}</button>)}
        </div>
      </div>)}
    </>}
    {error&&<p className="command-dialog-error" role="alert">{error}</p>}
  </section>;
}
