import {useCallback,useEffect,useRef,useState} from 'react';
import type {Chunk} from '../shared/types';
import type {GitStagedPreview} from '../shared/gitStatus';
import {errorMessage} from './files';
import {signalGitIndexChange} from './useGitRefresh';

export function useStagedChunks(projectId:string,path:string,revision:number) {
  const [preview,setPreview]=useState<GitStagedPreview>();
  const [readError,setReadError]=useState('');
  const [actionError,setActionError]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const mounted=useRef(false);
  const readNumber=useRef(0);
  const read=useCallback(async()=>{
    const number=++readNumber.current;
    try{
      const next=await window.revu.git.stagedPreview(projectId,path);
      if(!mounted.current||readNumber.current!==number)return;
      setReadError('');
      setPreview(previous=>previous?.version===next.version&&previous.reason===next.reason&&previous.text===next.text&&previous.patch===next.patch?previous:next);
    }catch(error){
      if(!mounted.current||readNumber.current!==number)return;
      setReadError(errorMessage(error));setPreview(undefined);
    }
  },[projectId,path]);
  useEffect(()=>{
    mounted.current=true;
    void read();
    return ()=>{mounted.current=false;readNumber.current++;};
  },[read,revision]);

  async function unstage(chunk:Chunk){
    if(!preview||!mounted.current||running.current)return;
    running.current=true;setBusy(true);setActionError('');
    try{
      await window.revu.git.unstageChunk(projectId,path,preview.version,chunk);
    }catch(error){
      if(mounted.current)setActionError(errorMessage(error));
    }finally{
      signalGitIndexChange(projectId);
      if(mounted.current)await read();
      running.current=false;
      if(mounted.current)setBusy(false);
    }
  }
  return {preview,readError,actionError,busy,unstage};
}
