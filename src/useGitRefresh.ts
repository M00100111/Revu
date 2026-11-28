import {useCallback, useEffect, useState} from 'react';

// Git can also change outside Revu. Combine filesystem events from a single
// save or Git operation before asking a visible pane for its next snapshot.
export function useGitRefresh(projectId:string|null, view:Window=window) {
  const [revision,setRevision]=useState(0);
  const refresh=useCallback(()=>setRevision(value=>value+1),[]);
  useEffect(()=>{
    if(!projectId)return;
    let timer:number|undefined;
    const schedule=()=>{
      if(timer!==undefined)return;
      timer=window.setTimeout(()=>{timer=undefined;refresh();},80);
    };
    const changed=(id:string)=>{if(id===projectId)schedule();};
    const unsubscribe=window.revu.onProjectChanged(changed);
    const unwatch=window.revu.git.onGitWorktreeChanged(changed);
    view.addEventListener('focus',schedule);
    return ()=>{
      unsubscribe();unwatch();view.removeEventListener('focus',schedule);window.clearTimeout(timer);
    };
  },[projectId,view,refresh]);
  return {revision,refresh};
}
