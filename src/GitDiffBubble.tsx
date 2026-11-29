import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {usePanelWindow} from './PanelPortal';

export default function GitDiffBubble({anchor,label,onClose,children}:{
  anchor:HTMLElement;label:string;onClose:()=>void;children:ReactNode;
}) {
  const panel=usePanelWindow();
  const bubble=useRef<HTMLElement>(null);
  const [position,setPosition]=useState({left:0,top:0});
  useLayoutEffect(()=>{
    const element=bubble.current;
    if(!element)return;
    const place=()=>{
      const row=anchor.getBoundingClientRect(), box=element.getBoundingClientRect();
      const right=row.right+6;
      const left=right+box.width<=panel.innerWidth-6 ? right : Math.max(6,row.left-box.width-6);
      const top=Math.max(6,Math.min(row.top,panel.innerHeight-box.height-6));
      setPosition(current=>current.left===left && current.top===top?current:{left,top});
    };
    place();
    const resize=new ResizeObserver(place);
    resize.observe(element);resize.observe(anchor);
    panel.addEventListener('resize',place);panel.addEventListener('scroll',place,true);
    return ()=>{
      resize.disconnect();panel.removeEventListener('resize',place);panel.removeEventListener('scroll',place,true);
    };
  },[anchor,panel]);
  useEffect(()=>{
    const outside=(event:PointerEvent)=>{
      const target=event.target as Node;
      if(!anchor.contains(target) && !bubble.current?.contains(target))onClose();
    };
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')onClose();};
    panel.addEventListener('pointerdown',outside);panel.addEventListener('keydown',escape);
    return ()=>{panel.removeEventListener('pointerdown',outside);panel.removeEventListener('keydown',escape);};
  },[anchor,panel,onClose]);
  return createPortal(<section ref={bubble} className="git-staged-bubble" data-app-scrollbars aria-label={label} style={position}>
    {children}
  </section>,panel.document.body);
}
