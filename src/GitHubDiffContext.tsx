import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import type {CommentTarget,ReviewThread} from '../shared/githubChanges';
import {diffCommit,type GitHubDiffDocument,type GitHubDiffSource} from './githubDiff';
import {fileThreadOrder} from './githubChangeTree';
import GitHubDiscussion from './GitHubDiscussion';

export interface DiffReveal {chunkId?:string;threadId?:string}
interface DiscussionOptions {
  compose?:boolean;
  focusId?:string;
}
interface Discussion extends DiscussionOptions {
  key:number;
  source:GitHubDiffSource;
  anchor:HTMLElement;
  target:CommentTarget;
  ids:Set<string>;
  compose:boolean;
}
interface Controller {
  active?:GitHubDiffDocument;
  activeChunk?:string;
  selectChunk:(id?:string)=>void;
  open:(doc:GitHubDiffDocument,keep:boolean,reveal?:DiffReveal)=>void;
  discussion?:Discussion;
  discuss:(source:GitHubDiffSource,anchor:HTMLElement,target:CommentTarget,threads:ReviewThread[],options?:DiscussionOptions)=>void;
  closeDiscussion:()=>void;
}
const Context=createContext<Controller|null>(null);
export function useGitHubDiff(){
  const controller=useContext(Context);
  if(!controller)throw new Error('Missing GitHub diff provider');
  return controller;
}

type JumpToThread=(thread:ReviewThread)=>void;

function DiscussionPopup({item,onClose,onJump}:{item:Discussion;onClose:()=>void;onJump?:JumpToThread}){
  const {source,anchor,target,compose,focusId,ids}=item;
  const {repo,detail,remote}=source;
  useSyncExternalStore(remote.subscribe,remote.snapshot);
  const threads=remote.threads?.filter(thread=>ids.has(thread.id)||(onJump&&thread.path===target.path))??[];
  if(onJump)threads.sort(fileThreadOrder);
  const sha=target.line?diffCommit(source):detail.headSha;
  const fileAvailable=!!target.line||!!remote.all?.files.some(file=>file.path===target.path);
  const wrongCommit=!!remote.pending?.commitSha&&remote.pending.commitSha!==sha;
  const error=remote.all&&remote.all.headSha!==detail.headSha
    ?{message:'This pull request has changed. Refresh and reopen the file.'}
    :wrongCommit&&compose
      ?{message:'A pending review belongs to a different commit. Finish that review first.'}:remote.pendingError;
  useLayoutEffect(()=>{
    // The tree can replace its rows when jumping to a historical comparison.
    // Its popup lives with Files changed, independently of the editor overlay.
    if(onJump)return;
    const observer=new MutationObserver(()=>{if(!anchor.isConnected)onClose();});
    observer.observe(anchor.ownerDocument.body,{childList:true,subtree:true});
    return ()=>observer.disconnect();
  },[anchor,onClose,onJump]);
  return <GitHubDiscussion anchor={anchor} placement={target.line?'line':'side'} target={target}
    threads={threads} focusId={focusId} compose={compose} canCreate={!error&&!wrongCommit&&fileAvailable} pending={remote.pending}
    pendingError={error} prAuthor={detail.author} onClose={onClose} onJump={onJump}
    manageAccess={()=>void window.revu.github.manageAccess(repo)}
    onAction={action=>remote.comment(window.revu.github,repo,detail.number,
      action.kind==='new'&&source.range&&target.line?{...action,commitSha:sha}:action,detail.headSha)}/>;
}

export function useDiscussion(onJump?:JumpToThread){
  const [discussion,setDiscussion]=useState<Discussion>();
  const seq=useRef(0);
  const closeDiscussion=useCallback(()=>setDiscussion(undefined),[]);
  const discuss=useCallback<Controller['discuss']>((source,anchor,target,threads,{compose=!threads.length,focusId}={})=>{
    setDiscussion({key:++seq.current,source,anchor,target,ids:new Set(threads.map(thread=>thread.id)),focusId,compose});
  },[]);
  const reanchor=useCallback((anchor:HTMLElement)=>{
    setDiscussion(item=>item&&item.anchor!==anchor?{...item,anchor}:item);
  },[]);
  const popup=discussion&&<DiscussionPopup key={discussion.key} item={discussion} onClose={closeDiscussion} onJump={onJump}/>;
  return {discussion,discuss,closeDiscussion,reanchor,popup};
}

export function GitHubDiffProvider({children,active,onOpen}:{
  children:ReactNode;active?:GitHubDiffDocument;onOpen:Controller['open'];
}){
  const {discussion,discuss,closeDiscussion,popup}=useDiscussion();
  const [activeChunk,selectChunk]=useState<string>();
  const opener=useRef(onOpen);
  useLayoutEffect(()=>{opener.current=onOpen;});
  const open=useCallback<Controller['open']>((doc,keep,reveal)=>{
    opener.current(doc,keep,reveal);
  },[]);
  useEffect(()=>window.revu.github.onChange(state=>{if(state.status==='signedOut')closeDiscussion();}),[closeDiscussion]);
  useLayoutEffect(()=>{selectChunk(undefined);},[active?.id]);
  return <Context.Provider value={{open,active,activeChunk,selectChunk,discussion,discuss,closeDiscussion}}>
    {children}
    {popup}
  </Context.Provider>;
}
