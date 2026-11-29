import { useEffect,useLayoutEffect,useRef,useState } from 'react';
import { createPortal } from 'react-dom';
import ScrollbarScope from './ScrollbarScope';

export interface RevuContextMenuItem<T extends string=string> {
  id:T;
  label:string;
  title?:string;
  disabled?:boolean;
  separatorBefore?:boolean;
}

interface ContextMenuRequest {
  owner:Window;
  x:number;
  y:number;
  items:readonly RevuContextMenuItem[];
  heading?:string;
  resolve:(value:string|null)=>void;
}

let openContextMenu:((request:ContextMenuRequest)=>void)|undefined;

export const showContextMenu=<T extends string>(event:{clientX:number;clientY:number;currentTarget?:EventTarget|null;preventDefault:()=>void},items:readonly RevuContextMenuItem<T>[],heading?:string)=>{
  event.preventDefault();
  return new Promise<T|null>(resolve=>{
    if(!openContextMenu){resolve(null);return;}
    const owner=(event.currentTarget as Node|null)?.ownerDocument?.defaultView??window;
    openContextMenu({owner,x:event.clientX,y:event.clientY,items,heading,resolve:value=>resolve(value as T|null)});
  });
};

export default function ContextMenuHost(){
  const [request,setRequest]=useState<ContextMenuRequest|null>(null);
  const [position,setPosition]=useState({left:0,top:0});
  const requestRef=useRef<ContextMenuRequest|null>(null);
  const menuRef=useRef<HTMLDivElement|null>(null);
  const finish=(value:string|null)=>{
    const current=requestRef.current;if(!current)return;
    requestRef.current=null;setRequest(null);current.resolve(value);
  };
  useEffect(()=>{
    openContextMenu=next=>{
      requestRef.current?.resolve(null);requestRef.current=next;
      setPosition({left:next.x,top:next.y});setRequest(next);
    };
    return()=>{if(openContextMenu){openContextMenu=undefined;}requestRef.current?.resolve(null);requestRef.current=null;};
  },[]);
  useLayoutEffect(()=>{
    if(!request||!menuRef.current)return;
    const rect=menuRef.current.getBoundingClientRect();const margin=6;
    setPosition({left:Math.max(margin,Math.min(request.x,request.owner.innerWidth-rect.width-margin)),top:Math.max(margin,Math.min(request.y,request.owner.innerHeight-rect.height-margin))});
    menuRef.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  },[request]);
  useEffect(()=>{
    if(!request)return;
    const {owner}=request;const close=()=>finish(null);
    owner.addEventListener('blur',close);owner.addEventListener('resize',close);owner.addEventListener('pagehide',close);
    return()=>{owner.removeEventListener('blur',close);owner.removeEventListener('resize',close);owner.removeEventListener('pagehide',close);};
  },[request]);
  if(!request)return null;
  const moveFocus=(event:React.KeyboardEvent)=>{
    if(event.key==='Escape'){event.preventDefault();finish(null);return;}
    if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
    event.preventDefault();const buttons=[...menuRef.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const current=buttons.indexOf(request.owner.document.activeElement as HTMLButtonElement);const step=event.key==='ArrowDown'?1:-1;
    buttons[(current+step+buttons.length)%buttons.length]?.focus();
  };
  return createPortal(<ScrollbarScope><div className="revu-context-menu-layer" onPointerDown={event=>{if(event.target===event.currentTarget)finish(null);}} onContextMenu={event=>event.preventDefault()}>
    <div ref={menuRef} className="revu-context-menu" role="menu" aria-label={request.heading} style={position} onKeyDown={moveFocus} onPointerDown={event=>event.stopPropagation()}>
      {request.heading&&<div className="revu-context-menu-heading">{request.heading}</div>}
      {request.items.map(item=><button type="button" role="menuitem" className={item.separatorBefore?'separator':''} disabled={item.disabled}
        key={item.id} title={item.title} onClick={()=>finish(item.id)}>{item.label}</button>)}
    </div>
  </div></ScrollbarScope>,request.owner.document.body);
}
