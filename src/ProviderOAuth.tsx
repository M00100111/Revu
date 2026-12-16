import {useEffect,useRef,useState} from 'react';
import type {PiOAuthEvent,PiProviderField} from '../shared/piTypes';
import {errorMessage} from './files';
import Icon from './Icon';

type Notify=(level:'info'|'error',message:string)=>void;
type Authorization=Extract<PiOAuthEvent,{type:'authorization'}>;
interface OAuthState {
  authorization?:Authorization;
  progress?:string;
  info:Extract<PiOAuthEvent,{type:'info'}>[];
}

async function openBrowser(url:string,notify:Notify){
  try{
    if(await window.revu.openExternal(url))return;
  }catch{}
  notify('error','Could not open the browser. Copy the link to continue.');
}

export function useProviderOAuth(notify:Notify,showFields:(fields:PiProviderField[])=>void,onSuccess:()=>void){
  const [state,setState]=useState<OAuthState>();
  const active=useRef<{id:string;providerId:string;unsubscribe:()=>void;cancelled:boolean}|null>(null);
  const cancel=()=>{
    const flow=active.current;
    if(!flow||flow.cancelled)return;
    flow.cancelled=true;
    void window.revu.agent.providerOAuth(flow.providerId,{type:'cancel',id:flow.id}).catch(()=>{});
  };
  useEffect(()=>()=>{
    cancel();
    active.current?.unsubscribe();
    active.current=null;
  },[]);

  const start=async(providerId:string,replace:boolean)=>{
    if(active.current)return;
    const id=crypto.randomUUID();
    let opened='';
    const unsubscribe=window.revu.agent.onProviderOAuth(update=>{
      if(update.id!==id||active.current?.id!==id||active.current.cancelled)return;
      const {event}=update;
      if(event.type==='fields'){showFields(event.fields);return;}
      if(event.type==='authorization'&&event.url!==opened){
        opened=event.url;
        void openBrowser(event.url,notify);
      }
      setState(previous=>{
        if(!previous)return previous;
        if(event.type==='authorization')return {...previous,authorization:event,progress:undefined};
        if(event.type==='progress')return {...previous,progress:event.message};
        return {...previous,info:[...previous.info,event]};
      });
    });
    active.current={id,providerId,unsubscribe,cancelled:false};
    setState({info:[]});
    try{
      const response=await window.revu.agent.providerOAuth(providerId,{type:'start',id,replace});
      if(!response.ok)throw new Error(response.error||'Sign-in failed.');
      if(active.current?.id===id)onSuccess();
    }catch(error){
      if(active.current?.id===id&&!active.current.cancelled)notify('error',errorMessage(error));
    }finally{
      unsubscribe();
      if(active.current?.id===id){
        active.current=null;
        showFields([]);
        setState(undefined);
      }
    }
  };
  const answer=async(fieldId:number,value:string)=>{
    const flow=active.current;
    if(!flow||flow.cancelled)return;
    const result=await window.revu.agent.providerOAuth(flow.providerId,{type:'answer',id:flow.id,fieldId,value});
    if(!result.ok&&active.current===flow&&!flow.cancelled)throw new Error(result.error||'Could not submit the answer.');
  };
  return {state,start,answer,cancel};
}

export function OAuthProgress({state,waiting,notify}:{state:OAuthState;waiting:boolean;notify:Notify}){
  const {authorization,progress,info}=state;
  const copy=async(value:string)=>{
    try{
      if(await window.revu.copyText(value)){notify('info','Copied to clipboard.');return;}
    }catch{}
    notify('error','Could not copy to clipboard.');
  };
  return <>
    {info.map((item,index)=><div className="provider-info" key={index}>{item.message}
      {item.links?.map(link=><button type="button" key={link.url} onClick={()=>void window.revu.openExternal(link.url)}>{link.label||link.url}</button>)}
    </div>)}
    {authorization&&<div className="provider-authorization">
      {authorization.instructions&&<div>{authorization.instructions}</div>}
      {authorization.code&&<div className="provider-field"><span>Device Code</span>
        <div className="provider-device-code"><code>{authorization.code}</code>
          <button type="button" aria-label="Copy device code" className="agent-icon-button" onClick={()=>void copy(authorization.code!)}><Icon name="copy" size={14}/></button>
        </div>
      </div>}
      <div className="model-section-actions">
        <button type="button" className="secondary" onClick={()=>void openBrowser(authorization.url,notify)}>Open Browser</button>
        <button type="button" className="secondary" onClick={()=>void copy(authorization.url)}>Copy Link</button>
      </div>
    </div>}
    {(waiting||progress)&&<div className="provider-progress" role="status">{progress||'Waiting for authorization…'}</div>}
  </>;
}
