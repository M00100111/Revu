import { useRef, type PointerEvent } from 'react';

export default function ResizeHandle({width,onResize,label='Resize sidebar',edge='right'}:{
  width?:number;onResize:(width:number)=>void;label?:string;edge?:'left'|'right';
}){
  const drag=useRef<{id:number;x:number;width:number}|null>(null);
  function start(event:PointerEvent<HTMLDivElement>){
    if(event.button!==0)return;
    event.preventDefault();
    drag.current={id:event.pointerId,x:event.clientX,width:width??event.currentTarget.parentElement!.getBoundingClientRect().width};
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event:PointerEvent<HTMLDivElement>){
    if(drag.current?.id!==event.pointerId)return;
    const movement=event.clientX-drag.current.x;
    onResize(Math.max(250,drag.current.width+(edge==='left'?-movement:movement)));
  }
  return <div className="resize-handle" data-edge={edge} role="separator" aria-label={label}
    aria-orientation="vertical" onPointerDown={start} onPointerMove={move} onLostPointerCapture={()=>{drag.current=null;}}/>;
}
