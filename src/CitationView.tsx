import {usePanelWindow} from './PanelPortal';
import {createContext,Fragment,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {copyReference,references,type CitationReference,type CiteTarget,type DraftSelection} from '../shared/citations';
import Icon from './Icon';
import {CitationCode,type SnapshotTokenizer} from './CitationCode';

type Preview={anchor:HTMLElement;snapshot:DraftSelection};
const PreviewContext=createContext<(preview:Preview)=>void>(()=>{});
type CheckTarget=(ref:CiteTarget,refresh?:boolean)=>Promise<boolean>;
const TargetContext=createContext<CheckTarget|undefined>(undefined);
export function CitationPreviews({epoch,children,tokenize,checkTarget}:{epoch:string;children:ReactNode;tokenize?:SnapshotTokenizer;checkTarget?:CheckTarget}){
  const panelWindow=usePanelWindow();
  const [preview,setPreview]=useState<Preview|null>(null),panel=useRef<HTMLElement>(null);
  const [fileRevision,setFileRevision]=useState(0);
  useEffect(()=>{
    if(!checkTarget)return;
    let timer:number|undefined;
    const invalidate=()=>{if(timer===undefined)timer=panelWindow.setTimeout(()=>{timer=undefined;setFileRevision(n=>n+1);},120);};
    const unsubscribe=window.revu?.onProjectChanged?.(invalidate);
    panelWindow.addEventListener('focus',invalidate);
    return ()=>{unsubscribe?.();panelWindow.removeEventListener('focus',invalidate);panelWindow.clearTimeout(timer);};
  },[checkTarget,panelWindow]);
  const exists=useMemo<CheckTarget|undefined>(()=>{
    if(!checkTarget)return;
    const paths=new Map<string,Promise<boolean>>();
    return (ref,refresh)=>{
      const cached=paths.get(ref.path);
      if(cached&&!refresh)return cached;
      const pending=checkTarget(ref);paths.set(ref.path,pending);return pending;
    };
  },[checkTarget,fileRevision]);
  useLayoutEffect(()=>setPreview(null),[epoch]);
  useLayoutEffect(()=>{
    if(!preview||!panel.current)return;
    const anchor=preview.anchor,element=panel.current,chat=anchor.closest('.agent-chat'),body=anchor.closest('.agent-chat-body');
    const position=()=>{
      const rect=anchor.getBoundingClientRect(),bounds=chat?.getBoundingClientRect(),clip=body?.getBoundingClientRect();
      const left=Math.max(0,bounds?.left??0)+8,right=Math.min(panelWindow.innerWidth,bounds?.right??panelWindow.innerWidth)-8;
      const top=Math.max(0,bounds?.top??0)+8,bottom=Math.min(panelWindow.innerHeight,bounds?.bottom??panelWindow.innerHeight)-8;
      if(!anchor.isConnected||!rect.width||rect.bottom<(clip?.top??top-8)||rect.top>(clip?.bottom??bottom+8)){setPreview(null);return;}
      element.style.maxWidth=Math.max(1,Math.min(620,right-left))+'px';
      const preferred=Math.min(element.scrollHeight+2,440,panelWindow.innerHeight/2);
      const above=rect.top-6-top,below=bottom-rect.bottom-6,placeAbove=above>=preferred||(below<preferred&&above>=below);
      element.style.maxHeight=Math.max(1,Math.min(440,panelWindow.innerHeight/2,placeAbove?above:below))+'px';
      element.style.left=Math.max(left,Math.min(rect.left+(rect.width-element.offsetWidth)/2,right-element.offsetWidth))+'px';
      element.style.top=(placeAbove?rect.top-6-element.offsetHeight:rect.bottom+6)+'px';
    };
    const dismiss=(event:PointerEvent)=>{const target=event.target as Node;if(!element.contains(target)&&!anchor.contains(target))setPreview(null);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setPreview(null);anchor.focus();}};
    position();const observer=new panelWindow.ResizeObserver(position);observer.observe(element);observer.observe(anchor);if(chat)observer.observe(chat);
    panelWindow.addEventListener('scroll',position,true);panelWindow.addEventListener('resize',position);
    panelWindow.document.addEventListener('keydown',escape,true);panelWindow.document.addEventListener('pointerdown',dismiss);
    return()=>{observer.disconnect();panelWindow.removeEventListener('scroll',position,true);panelWindow.removeEventListener('resize',position);panelWindow.document.removeEventListener('keydown',escape,true);panelWindow.document.removeEventListener('pointerdown',dismiss);};
  },[preview,panelWindow]);
  return <TargetContext.Provider value={exists}><PreviewContext.Provider value={next=>setPreview(current=>current?.anchor===next.anchor?null:next)}>{children}
    {preview&&createPortal(<aside role="dialog" aria-label={preview.snapshot.customType==='cite_conflict'?'Conflict':preview.snapshot.customType==='cite_diff'?'Diff snapshot':'Code snapshot'} ref={panel} data-app-scrollbars className="citation-preview"><CitationCode snapshot={preview.snapshot} tokenize={tokenize}/></aside>,panelWindow.document.body)}
  </PreviewContext.Provider></TargetContext.Provider>;
}
export function CitationChip({reference,snapshot,onGoto,onEdit,onCopy,onDelete,onView}:{reference:CitationReference;snapshot?:DraftSelection;onGoto:(target:CiteTarget)=>void;onEdit?:()=>void;onCopy?:()=>void;onDelete?:()=>void;onView?:(anchor:HTMLElement)=>void}){
  const chip=useRef<HTMLSpanElement>(null);
  const check=useContext(TargetContext);
  const [available,setAvailable]=useState<boolean|null>(null);
  const [inspecting,setInspecting]=useState(false);
  const gitSnapshot=snapshot?.customType==='cite_diff'||snapshot?.customType==='cite_conflict';
  const {path,directory,line,lastLine}=reference;
  useEffect(()=>{
    if(!gitSnapshot||!check)return;
    let active=true;
    void check({path,directory},inspecting).then(value=>{if(active)setAvailable(value);})
      .catch(()=>{if(active)setAvailable(false);});
    return ()=>{active=false;};
  },[check,path,directory,gitSnapshot,inspecting]);
  const filename=(path.replace(/\/$/,'').split('/').at(-1)??path)+(directory?'/':'');
  const location=filename+(line?':'+line+(lastLine!==line?'–'+lastLine:''):'');
  let label:ReactNode='@'+location;
  if(snapshot?.customType==='cite_diff')label=<><strong data-kind={snapshot.kind}>{{add:'A',modify:'M',delete:'D'}[snapshot.kind]}</strong>{' '+location}
    {snapshot.after.lineCount>0&&<span data-kind="add">{' +'+snapshot.after.lineCount}</span>}
    {snapshot.before.lineCount>0&&<span data-kind="delete">{' −'+snapshot.before.lineCount}</span>}</>;
  if(snapshot?.customType==='cite_conflict')label=<><strong data-kind="conflict">C</strong>{' '+location}
    {snapshot.choice&&' · '+snapshot.choice[0].toUpperCase()+snapshot.choice.slice(1)}</>;
  return <span ref={chip} className="cite-chip" contentEditable={false} tabIndex={0} role="group" aria-label={reference.raw} title={reference.raw}
    data-citation-kind={snapshot?.customType??'cite'} onMouseEnter={()=>setInspecting(true)} onMouseLeave={()=>setInspecting(false)}
    onFocus={()=>setInspecting(true)} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setInspecting(false);}}>
    <span className="cite-label">{label}</span><span className="cite-tools">
    <button type="button" title="Go to" aria-label="Go to" disabled={!!check&&gitSnapshot&&available!==true}
      onClick={()=>onGoto(snapshot?{...reference,snapshot}:reference)}><Icon name="goTo" size={16}/></button>
    {onEdit&&!reference.line&&<button type="button" title="Editor" aria-label="Edit reference" onMouseDown={event=>event.preventDefault()} onClick={onEdit}><Icon name="editReference" size={12}/></button>}
    {onView&&<button type="button" title="View snapshot" aria-label="View snapshot" onClick={()=>{if(chip.current)onView(chip.current);}}><span className="citation-view-ink"><Icon name="view" size={13}/></span></button>}
    {onCopy&&<button type="button" title="Copy reference" aria-label="Copy reference" onClick={onCopy}><span className="citation-copy-ink"><Icon name="copy" size={13}/></span></button>}
    {onDelete&&<button type="button" title="Delete reference" aria-label="Delete reference" onClick={onDelete}><Icon name="delete" size={13}/></button>}
  </span></span>;
}
export function CitationBubble({text,selections=[],epoch,onGoto,onCopy}:{text:string;selections?:DraftSelection[];epoch:string;onGoto:(target:CiteTarget)=>void;onCopy:(text:string,snapshot?:DraftSelection)=>void}){
  const showPreview=useContext(PreviewContext);
  const [expanded,setExpanded]=useState<Set<number>>(()=>new Set());
  useEffect(()=>setExpanded(new Set()),[epoch]);
  const toggle=(offset:number)=>setExpanded(current=>{const next=new Set(current);if(!next.delete(offset))next.add(offset);return next;});
  const parts:React.ReactNode[]=[];
  const renderText=(start:number,end:number)=>{
    let cursor=start;for(const ref of references(text.slice(start,end))){const offset=start+ref.offset;const snapshot=selections.find(item=>item.offset===offset);parts.push(text.slice(cursor,offset));
      parts.push(<CitationChip key={offset} reference={ref} snapshot={snapshot} onGoto={onGoto} onCopy={()=>onCopy(copyReference(ref),snapshot)}
        onView={snapshot&&ref.line?anchor=>showPreview({anchor,snapshot}):undefined}/>);cursor=offset+ref.raw.length;
    }parts.push(text.slice(cursor,end));
  };
  let cursor=0;for(const match of text.matchAll(/(?:^|(?<=\n))<skill\s+name="([^"\n]+)"\s+location="[^"\n]*">[^]*?^<\/skill>(?=\r?$)/gm)){
    const offset=match.index;renderText(cursor,offset);parts.push(<Fragment key={'skill'+offset}><button type="button" className="skill-chip" aria-expanded={expanded.has(offset)} onClick={()=>toggle(offset)}>/{match[1]}</button>{expanded.has(offset)&&<span className="cite-details"><code>{match[0]}</code></span>}</Fragment>);cursor=offset+match[0].length;
  }renderText(cursor,text.length);return <div className="agent-user-bubble">{parts}</div>;
}
