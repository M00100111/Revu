import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {usePanelWindow} from './PanelPortal';
import DiffPreview from './DiffPreview';
import StagedChunkActions from './StagedChunkActions';
import {useStagedChunks} from './useStagedChunks';

interface Props {
  projectId:string;
  path:string;
  anchor:HTMLElement;
  refreshKey:number;
  onClose:()=>void;
  onOpenPreview:(path:string)=>void;
}

export default function GitStatusPreview({projectId,path,anchor,refreshKey,onClose,onOpenPreview}:Props) {
  const panel=usePanelWindow();
  const bubble=useRef<HTMLElement>(null);
  const {preview,readError,actionError,unstage,busy}=useStagedChunks(projectId,path,refreshKey);
  const [position,setPosition]=useState({left:0,top:0});
  useLayoutEffect(()=>{
    const element=bubble.current;
    if(!element)return;
    const place=()=>{
      const row=anchor.getBoundingClientRect();
      const box=element.getBoundingClientRect();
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
      resize.disconnect();
      panel.removeEventListener('resize',place);panel.removeEventListener('scroll',place,true);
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
  return createPortal(<section ref={bubble} className="git-staged-bubble" aria-label="Staged diff" style={position}>
    <header><span title={path}>{path}</span><button type="button" disabled={!preview || !!preview.reason}
      onClick={()=>{onClose();onOpenPreview(path);}}>Open Preview</button></header>
    {actionError&&<p className="git-error" role="alert">{actionError}</p>}
    {readError ? <p className="git-error" role="alert">{readError}</p>
      : !preview ? <p className="git-empty">Loading diff…</p>
      : preview.reason ? <p className="git-empty">{preview.reason}</p>
      : preview.chunks.length ? <div className="staged-chunk-list" data-panel-scroll>
        {preview.chunks.map(chunk=><section key={chunk.id} data-staged-chunk={chunk.id}>
          <StagedChunkActions chunk={chunk} busy={busy} onUnstage={unstage}/>
          <DiffPreview oldText={chunk.oldText} newText={chunk.newText} highlightChanges={chunk.kind==='modify'}/>
        </section>)}
      </div>
      : preview.patch ? <pre className="git-staged-patch" data-panel-scroll>{preview.patch}</pre>
      : <p className="git-empty">No staged changes</p>}
  </section>,panel.document.body);
}
