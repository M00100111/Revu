import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {GitStagedPreview} from '../shared/gitStatus';
import {gitErrorText} from './GitDialog';
import {usePanelWindow} from './PanelPortal';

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
  const [preview,setPreview]=useState<GitStagedPreview>();
  const [error,setError]=useState('');
  const [position,setPosition]=useState({left:0,top:0});
  useEffect(()=>{
    let active=true;
    void window.revu.git.stagedPreview(projectId,path).then(result=>{
      if(active){setPreview(result);setError('');}
    }).catch(error=>{if(active){setError(gitErrorText(error));setPreview(undefined);}});
    return ()=>{active=false;};
  },[projectId,path,refreshKey]);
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
    {error ? <p className="git-error" role="alert">{error}</p>
      : !preview ? <p className="git-empty">Loading diff…</p>
      : preview.reason ? <p className="git-empty">{preview.reason}</p>
      : <pre className="git-staged-patch" data-panel-scroll tabIndex={0}>{preview.patch.split('\n').map((line,index)=>{
        const kind=line.startsWith('@@')?'hunk':line.startsWith('+++ ') || line.startsWith('--- ')?undefined
          :line.startsWith('+')?'add':line.startsWith('-')?'delete':undefined;
        return <span key={index} data-kind={kind}>{line}{'\n'}</span>;
      })}</pre>}
  </section>,panel.document.body);
}
