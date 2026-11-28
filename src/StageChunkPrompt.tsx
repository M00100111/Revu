import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {chunkCommand,type GitStageChunkRequest} from '../shared/gitStatus';
import {reviewItems} from './ReviewActions';
import type {OpenFile} from './editor';
import {errorMessage} from './files';

export interface StageChunkSelection {
  file:OpenFile;
  request:GitStageChunkRequest;
  anchor:HTMLButtonElement;
}

export function stageUnavailable(file:OpenFile) {
  return !file.baselineHash || file.dirty || file.computing || file.saving || file.syncing ||
    !!(file.reason || file.syncError || file.diffError);
}

export default function StageChunkPrompt({selection,toolbar,onClose,onFinished}:{
  selection:StageChunkSelection;toolbar?:HTMLElement;onClose:()=>void;
  onFinished:(file:OpenFile,error?:string)=>void;
}) {
  const {file,request,anchor}=selection;
  const popup=useRef<HTMLDivElement>(null);
  const lastBounds=useRef(anchor.getBoundingClientRect());
  const lock=useRef(false);
  const [busy,setBusy]=useState(false);
  const [position,setPosition]=useState({left:0,top:0});
  useLayoutEffect(()=>{
    const place=()=>{
      const button=toolbar?.querySelector('.chunk-stage-button')??anchor;
      if(button.isConnected)lastBounds.current=button.getBoundingClientRect();
      const bounds=lastBounds.current, box=popup.current?.getBoundingClientRect();
      if(!box)return;
      const above=bounds.top-6-box.height;
      const top=above>=4?above:Math.max(4,Math.min(bounds.bottom+6,window.innerHeight-box.height-4));
      const left=Math.max(4,Math.min(bounds.left,window.innerWidth-box.width-4));
      setPosition(previous=>previous.left===left&&previous.top===top?previous:{left,top});
    };
    place();
    window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
    return ()=>{window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
  },[anchor,toolbar]);
  useEffect(()=>{
    popup.current?.querySelector('button')?.focus({preventScroll:true});
    const outside=(event:PointerEvent)=>{
      if(!lock.current && !popup.current?.contains(event.target as Node) && !anchor.contains(event.target as Node))onClose();
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!lock.current){event.preventDefault();onClose();anchor.focus({preventScroll:true});}
    };
    window.addEventListener('pointerdown',outside);window.addEventListener('keydown',escape);
    return ()=>{window.removeEventListener('pointerdown',outside);window.removeEventListener('keydown',escape);};
  },[onClose,anchor]);

  async function confirm(){
    if(lock.current)return;
    lock.current=true;setBusy(true);
    let issue:string|undefined;
    try{
      const current=reviewItems(file).find(item=>item.id===request.chunk.id);
      if(!current || ('decision' in current && current.decision==='rejected') || file.dirty ||
          file.baselineHash!==request.indexHash || file.synced.hash!==request.diskHash || file.model.isDisposed()){
        throw new Error('The chunk changed. Review the refreshed diff and select it again.');
      }
      await window.revu.git.stageChunk(file.project.id,file.path,request);
    }catch(error){issue=errorMessage(error);}
    finally{onClose();onFinished(file,issue);}
  }
  return createPortal(<div className="stage-chunk-prompt" role="dialog" aria-label="Stage this chunk?" ref={popup} style={position}>
    <span>Stage this chunk?</span>
    <div><button type="button" disabled={busy} onClick={()=>{onClose();anchor.focus({preventScroll:true});}}>Cancel</button>
      <button type="button" className="stage-confirm" title={chunkCommand} disabled={busy||file.dirty} onClick={()=>void confirm()}>Stage</button></div>
  </div>,document.body);
}
