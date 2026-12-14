import { useEffect, useState } from 'react';
import Icon from './Icon';
import ScrollbarScope from './ScrollbarScope';

export type NotificationLevel='persistent-info'|'info'|'success'|'warning'|'error';
interface AgentAction {type:'open-agent-session';projectId:string;sessionId:string;runKey?:string;question?:boolean}
interface CompareLink {key:string;url:string}
export type NotificationAction=AgentAction|{type:'compare-pull-request';suggestion:Promise<CompareLink|undefined>};
type Activate=(id:string,target?:'compare')=>void;
export interface AppNotification {
  id:string;level:NotificationLevel;message:string;createdAt:number;read:boolean;toast:boolean;count:number;
  action?:AgentAction;
  compare?:CompareLink|null;
}

function visibleLevel(level:NotificationLevel){return level==='persistent-info'?'info':level;}

function CopyNotification({message}:{message:string}){
  const [feedback,setFeedback]=useState<{copied:boolean}|null>(null);
  useEffect(()=>{
    if(!feedback)return;
    const timer=setTimeout(()=>setFeedback(null),1500);
    return()=>clearTimeout(timer);
  },[feedback]);
  async function copy(){
    try{setFeedback({copied:await window.revu.copyText(message)});}
    catch{setFeedback({copied:false});}
  }
  const label=feedback?(feedback.copied?'Copied':'Copy failed. Try again.'):'Copy notification';
  return <button type="button" className="icon-button" title={label} aria-label={label} onClick={()=>void copy()}>
    <Icon name={feedback?.copied?'check':'notificationCopy'} size={14}/>
  </button>;
}

function CompareButton({notification,onActivate}:{notification:AppNotification;onActivate:Activate}){
  if(!notification.compare)return null;
  return <div className="notification-compare">
    <button type="button" className="github-review-button" onClick={()=>onActivate(notification.id,'compare')}>
      Compare &amp; pull request
    </button>
  </div>;
}

function Toast({notification,onClose,onActivate}:{notification:AppNotification;onClose:(id:string)=>void;onActivate:Activate}){
  useEffect(()=>{
    if(notification.level!=='info'&&notification.level!=='success')return;
    const timer=setTimeout(()=>onClose(notification.id),5000);
    return()=>clearTimeout(timer);
  },[notification.id,notification.createdAt,notification.level,onClose]);
  return <article className={'notification-toast '+visibleLevel(notification.level)}
    role={notification.level==='error'?'alert':'status'}>
    <button className="notification-toast-body" onClick={()=>onActivate(notification.id)}>
      <span><strong>{visibleLevel(notification.level)}</strong>{notification.count>1&&<i>×{notification.count}</i>}</span>
      <p>{notification.message}</p>
    </button>
    <CompareButton notification={notification} onActivate={onActivate}/>
    <button className="icon-button" title="Dismiss" aria-label="Dismiss notification"
      onClick={()=>onClose(notification.id)}><Icon name="close" size={13}/></button>
  </article>;
}

export default function NotificationCenter({notifications,open,onClose,onDismissToast,onDelete,onActivate,onReadAll,onClear}:{
  notifications:AppNotification[];open:boolean;onClose:()=>void;onDismissToast:(id:string)=>void;
  onDelete:(id:string)=>void;onActivate:Activate;onReadAll:()=>void;onClear:()=>void;
}){
  const toasts=notifications.filter(notification=>notification.toast);
  return <>
    {open&&<section className="notification-center" role="dialog" aria-label="Notifications">
      <header><strong>Notifications</strong><div>
        <button className="icon-button" title="Read all" aria-label="Read all" disabled={!notifications.some(item=>!item.read)} onClick={onReadAll}><Icon name="readAll" size={15}/></button>
        <button className="icon-button" title="Clear notifications" aria-label="Clear notifications" disabled={!notifications.length} onClick={onClear}><Icon name="clear" size={15}/></button>
        <button className="icon-button" title="Close" aria-label="Close notifications" onClick={onClose}>
          <Icon name="close" size={14}/>
        </button>
      </div></header>
      <ScrollbarScope className="notification-list">
        {!notifications.length?<p className="notification-empty">No notifications</p>:notifications.map(notification=><article
          key={notification.id} className={'notification-item '+visibleLevel(notification.level)+(notification.read?' read':' unread')}>
          <button className="notification-item-body" onClick={()=>onActivate(notification.id)}>
            <span><strong>{visibleLevel(notification.level)}</strong>{notification.count>1&&<i>×{notification.count}</i>}
              <time>{new Date(notification.createdAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</time></span>
            <p>{notification.message}</p>
          </button>
          <div className="notification-item-actions">
            <CopyNotification message={notification.message}/>
            <button className="icon-button" title="Delete" aria-label="Delete notification"
              onClick={()=>onDelete(notification.id)}><Icon name="close" size={12}/></button>
          </div>
          <CompareButton notification={notification} onActivate={onActivate}/>
        </article>)}
      </ScrollbarScope>
    </section>}
    <div className="notification-toasts" aria-label="New notifications">
      {toasts.map(notification=><Toast key={notification.id} notification={notification} onClose={onDismissToast} onActivate={onActivate}/>) }
    </div>
  </>;
}
