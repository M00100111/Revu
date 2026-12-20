import {usePanelWindow} from './PanelPortal';
import { useEffect,useLayoutEffect,useRef,useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon';

export interface SelectOption {value:string;label:string;status?:string;description?:string}
export interface SelectGroup {label?:string;options:SelectOption[]}

export default function AgentSelect({value,groups,placeholder,onChange,disabled=false,placement='down',align='start',compact=false,showCheck=true,ariaLabel,searchPlaceholder,fitMenu=false}:{
  value?:string;groups:SelectGroup[];placeholder:string;onChange:(value:string)=>void;disabled?:boolean;
  placement?:'up'|'down'|'auto';align?:'start'|'end';compact?:boolean;showCheck?:boolean;ariaLabel?:string;searchPlaceholder?:string;fitMenu?:boolean;
}){
  const panelWindow=usePanelWindow();
  const [open,setOpen]=useState(false);const [menuStyle,setMenuStyle]=useState<React.CSSProperties>({});
  const root=useRef<HTMLDivElement|null>(null);const menu=useRef<HTMLDivElement|null>(null);
  const [query,setQuery]=useState('');
  const options=groups.flatMap(group=>group.options);const selected=options.find(option=>option.value===value);
  const term=query.trim().toLowerCase();
  const visible=term?groups.map(group=>({...group,options:group.options.filter(option=>
    option.label.toLowerCase().includes(term)||option.value.toLowerCase().includes(term))})).filter(group=>group.options.length):groups;
  useLayoutEffect(()=>{
    const trigger=root.current, list=menu.current;
    if(!open||!trigger||!list)return;
    const place=()=>{
      const rect=trigger.getBoundingClientRect();
      let width=compact?Math.max(96,rect.width):rect.width;
      if(fitMenu){
        list.style.width='max-content';
        width=Math.min(panelWindow.innerWidth-16,Math.max(width,list.offsetWidth+6));
        list.style.width=width+'px';
      }
      const left=Math.max(8,Math.min(panelWindow.innerWidth-width-8,align==='end'?rect.right-width:rect.left));
      const below=panelWindow.innerHeight-rect.bottom;
      const up=placement==='up'||(placement==='auto'&&below<292&&below<rect.top);
      setMenuStyle({position:'fixed',left,width,maxHeight:Math.max(fitMenu?0:100,Math.min(280,(up?rect.top:below)-12)),
        ...(up?{bottom:panelWindow.innerHeight-rect.top+5}:{top:rect.bottom+5})});
    };
    place();
    list.querySelector('input')?.focus({preventScroll:true});
    if(!fitMenu)return;
    const observer=new panelWindow.ResizeObserver(place);
    observer.observe(trigger);
    panelWindow.addEventListener('resize',place);
    return ()=>{observer.disconnect();panelWindow.removeEventListener('resize',place);};
  },[open,placement,align,compact,panelWindow,fitMenu]);
  useEffect(()=>{if(!open)setQuery('');},[open]);
  useEffect(()=>{if(!open)return;const outside=(event:PointerEvent|FocusEvent)=>{const target=event.target as Node;if(!root.current?.contains(target)&&!menu.current?.contains(target))setOpen(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false);};
    panelWindow.document.addEventListener('pointerdown',outside);panelWindow.document.addEventListener('focusin',outside);panelWindow.document.addEventListener('keydown',escape);
    return()=>{panelWindow.document.removeEventListener('pointerdown',outside);panelWindow.document.removeEventListener('focusin',outside);panelWindow.document.removeEventListener('keydown',escape);};
  },[open,panelWindow]);
  const closeMenu=()=>{
    setOpen(false);
    if(fitMenu)root.current?.querySelector('button')?.focus({preventScroll:true});
  };
  const choose=(next:string)=>{onChange(next);closeMenu();};
  const navigate=(event:React.KeyboardEvent)=>{
    if(!open||event.nativeEvent.isComposing)return;
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();closeMenu();return;
    }
    if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
    event.preventDefault();event.stopPropagation();
    const items=Array.from(menu.current!.querySelectorAll<HTMLElement>('input, [role=option]'));
    const index=items.indexOf(event.target as HTMLElement);
    const next=event.key==='ArrowDown'?index+1:index<=0?items.length-1:index-1;
    items[next]?.focus();
  };
  const keyDown=(event:React.KeyboardEvent<HTMLButtonElement>)=>{
    if(event.key==='Escape'){setOpen(false);return;}
    if(event.key==='Enter'||event.key===' '){event.preventDefault();setOpen(current=>!current);return;}
    if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
    event.preventDefault();const index=options.findIndex(option=>option.value===value);
    const next=event.key==='ArrowDown'?Math.min(options.length-1,index+1):index<0?options.length-1:Math.max(0,index-1);if(options[next])choose(options[next].value);
  };
  return <div className={'agent-select '+(compact?'compact':'')} ref={root}
    onBlur={event=>{const next=event.relatedTarget as Node|null;if(!root.current?.contains(next)&&!menu.current?.contains(next))setOpen(false);}}
    onKeyDownCapture={fitMenu?navigate:event=>{if(event.key==='Escape')setOpen(false);}}><button type="button" className="agent-select-trigger" disabled={disabled}
    aria-label={ariaLabel??placeholder} aria-haspopup="listbox" aria-expanded={open} onClick={()=>setOpen(current=>!current)} onKeyDown={keyDown}>
    <span className={selected?'':'placeholder'} title={fitMenu?selected?.label:undefined}>{selected?.label??placeholder}</span><Icon name="down" size={12}/></button>
    {open&&createPortal(<div ref={menu} style={menuStyle} data-app-scrollbars={root.current?.closest('[data-app-scrollbars]')?true:undefined} className="agent-select-menu" role="listbox">
      {searchPlaceholder&&<div className="agent-select-search"><input type="search" aria-label={searchPlaceholder} placeholder={searchPlaceholder} value={query}
        onChange={event=>{setQuery(event.target.value);if(menu.current)menu.current.scrollTop=0;}}
        onKeyDown={event=>{
          if(event.nativeEvent.isComposing)return;
          if(event.key==='ArrowDown'){event.preventDefault();menu.current?.querySelector<HTMLButtonElement>('button')?.focus();}
          if(event.key==='Enter'){event.preventDefault();const first=visible[0]?.options[0];if(first)choose(first.value);}
        }}/></div>}
      {(!visible.length||fitMenu&&!options.length)&&<div className="agent-select-empty">No matches</div>}
      {visible.map((group,index)=><section key={group.label??index}>
      {group.label&&<strong>{group.label}</strong>}{group.options.map(option=><button type="button" role="option" aria-selected={option.value===value}
        className={option.value===value?'selected':''} key={option.value} title={option.description??option.label} onClick={()=>choose(option.value)}>
        <span>{option.label}</span>{option.status&&<small>{option.status}</small>}{showCheck&&option.value===value&&<Icon name="check" size={11}/>}</button>)}</section>)}</div>,
        (fitMenu && root.current?.closest('dialog')) || panelWindow.document.body)}
  </div>;
}

