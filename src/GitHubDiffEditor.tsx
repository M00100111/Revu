import {useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentProps,type PointerEvent} from 'react';
import type {CommentTarget,ReviewThread} from '../shared/githubChanges';
import {commentRange,type PatchLine} from '../shared/githubPatch';
import {showContextMenu} from './ContextMenu';
import {monaco} from './editor';
import {threadsForDiff,threadState,type GitHubDiffDocument} from './githubDiff';
import {useGitHubDiff,type DiffReveal} from './GitHubDiffContext';
import Icon from './Icon';
import type ReadonlyEditor from './ReadonlyEditor';
import {GitSnapshotEditor,snapshotToolbarHeight,type Zone} from './StagedFileEditor';
import './GitHubDiffEditor.css';

type Editor=monaco.editor.IStandaloneCodeEditor;
interface Props {
  doc:GitHubDiffDocument;
  reveal?:DiffReveal;
  onRevealed:()=>void;
}
interface VisibleRow {row:PatchLine;top:number}
type Area=Props&{editor:Editor;zones:Zone[]};
const keyOf=(row:PatchLine)=>row.side+row.line;
const zoneTop=(editor:Editor,zone:Zone)=>zone.chunk.line===1?0:editor.getBottomForLineNumber(zone.chunk.line-1);
const removedTop=(editor:Editor,zone:Zone)=>zoneTop(editor,zone)+snapshotToolbarHeight-1;
const modelRows=(doc:GitHubDiffDocument)=>doc.snapshot.deleted?doc.left:doc.right;

function shadeOutsidePatch(editor:Editor,doc:GitHubDiffDocument){
  const marks:monaco.editor.IModelDeltaDecoration[]=[];
  const options={isWholeLine:true,className:'pr-outside-patch',marginClassName:'pr-outside-patch'};
  let start=1;
  // The parser inserts eligible rows in file order. Decorate each gap once,
  // leaving the context lines inside a hunk and deleted-line view zones untouched.
  const gap=(end:number)=>{
    if(start<=end)marks.push({range:new monaco.Range(start,1,end,1),options});
  };
  for(const line of modelRows(doc).keys()){
    gap(line-1);
    start=line+1;
  }
  gap(editor.getModel()!.getLineCount());
  return editor.createDecorationsCollection(marks);
}

// Deleted lines appear above the new lines in Monaco view zones. Compute just
// the visible rows, including when a single deletion fills the entire viewport.
function visibleRows({editor,zones,doc}:Area,height:number){
  const rows:VisibleRow[]=[];
  const bottom=editor.getLayoutInfo().height;
  const scroll=editor.getScrollTop();
  const lines=modelRows(doc);
  for(const range of editor.getVisibleRanges()){
    for(let line=range.startLineNumber;line<=range.endLineNumber;line++){
      const row=lines.get(line);
      if(row)rows.push({row,top:editor.getTopForLineNumber(line)-scroll});
    }
  }
  if(!doc.snapshot.deleted){
    for(const zone of zones){
      if(!zone.before)continue;
      const top=removedTop(editor,zone)-scroll;
      if(top>=bottom)break;
      const removed=doc.removed.get(zone.chunk.id);
      if(!removed)continue;
      for(let i=Math.max(0,Math.floor(-top/height));i<removed.length&&top+i*height<bottom;i++){
        rows.push({row:removed[i],top:top+i*height});
      }
    }
  }
  return rows;
}

function selectionTarget(editor:Editor,doc:GitHubDiffDocument){
  const selection=editor.getSelection();
  if(!selection)return;
  const {startLineNumber:start,endLineNumber:end,endColumn}=selection;
  const lines=modelRows(doc);
  const first=lines.get(start),last=lines.get(endColumn===1&&end>start?end-1:end);
  if(first&&last)return commentRange(doc.file.path,first,last);
}

function removedSelection(zone:Zone,doc:GitHubDiffDocument){
  const selection=window.getSelection(),node=zone.before;
  if(!node||!selection?.rangeCount||selection.isCollapsed)return;
  const range=selection.getRangeAt(0);
  if(!node.contains(range.commonAncestorContainer))return;
  const prefix=range.cloneRange();
  prefix.selectNodeContents(node);
  prefix.setEnd(range.startContainer,range.startOffset);
  const index=prefix.toString().split('\n').length-1;
  const count=range.toString().replace(/\n$/,'').split('\n').length;
  const lines=doc.removed.get(zone.chunk.id);
  const first=lines?.[index],last=lines?.[index+count-1];
  if(first&&last)return commentRange(doc.file.path,first,last);
}

function Comments(props:Area){
  const {doc,editor,zones,reveal,onRevealed}=props;
  const {file,remote}=doc;
  const {discuss,discussion,activeChunk,selectChunk}=useGitHubDiff();
  useSyncExternalStore(remote.subscribe,remote.snapshot);
  const anchor=useRef<HTMLSpanElement>(null);
  const [hover,setHover]=useState<PatchLine>();
  const [drag,setDrag]=useState<{first:PatchLine;target?:CommentTarget}>();
  const [,refresh]=useState(0);
  const threads=useMemo(()=>threadsForDiff(doc),[doc,remote.threads,remote.all?.headSha]);
  const byLine=useMemo(()=>{
    const groups=new Map<string,ReviewThread[]>();
    for(const thread of threads){
      const key=thread.fileLevel?'file':thread.side!+thread.line;
      const group=groups.get(key)??[];
      group.push(thread);
      groups.set(key,group);
    }
    return groups;
  },[threads]);
  const height=editor.getOption(monaco.editor.EditorOption.lineHeight);
  const layout=editor.getLayoutInfo();
  const rows=visibleRows(props,height);
  const selected=discussion?.anchor===anchor.current?discussion.target:undefined;
  const mark=drag?drag.target:selected;
  const rowAt=(y:number)=>{
    const offset=y-editor.getDomNode()!.getBoundingClientRect().top;
    return rows.find(item=>offset>=item.top&&offset<item.top+height)?.row;
  };
  const open=(target:CommentTarget,compose?:boolean,id?:string)=>{
    const group=byLine.get(target.line?target.side!+target.line:'file')??[];
    if(anchor.current)discuss(doc,anchor.current,target,group,{compose,focusId:id});
  };
  const controller=useRef({rowAt,open});
  useLayoutEffect(()=>{
    for(const zone of zones)zone.node.classList.toggle('active',zone.chunk.id===activeChunk);
  },[zones,activeChunk]);
  useLayoutEffect(()=>{controller.current={rowAt,open};});
  useLayoutEffect(()=>{
    const el=anchor.current;
    if(!el||!selected)return;
    const y=rows.find(item=>item.row.side===selected.side&&item.row.line===selected.line)?.top;
    const line=selected.line&&(selected.side==='LEFT'?doc.left:doc.right).get(selected.line);
    const offset=line?editor.getTopForLineNumber(line.displayLine)-editor.getScrollTop():0;
    el.style.top=Math.max(0,Math.min(layout.height-height,y??offset))+'px';
    el.dispatchEvent(new Event('github-diff-scroll'));
  });

  useLayoutEffect(()=>{
    editor.updateOptions({glyphMargin:true,folding:false,stickyScroll:{enabled:false},
      lineNumbersMinChars:Math.max(4,String(doc.left.size+editor.getModel()!.getLineCount()).length)});
    const node=editor.getDomNode()!;
    const shading=shadeOutsidePatch(editor,doc);
    const allowed=editor.createContextKey<boolean>('revuPrComment',false);
    let restoreContext:number|undefined;
    const updateAllowed=()=>allowed.set(restoreContext===undefined&&!!selectionTarget(editor,doc));
    const updateSelection=()=>{
      updateAllowed();
      const position=editor.getPosition();
      const chunk=position&&modelRows(doc).get(position.lineNumber)?.chunkId;
      selectChunk(chunk||undefined);
    };
    const action=editor.addAction({id:'revu.pr.comment',label:'Comment',precondition:'revuPrComment',
      contextMenuGroupId:'navigation',contextMenuOrder:1,run:()=>{
        const target=selectionTarget(editor,doc);
        if(target)controller.current.open(target,true);
      }});
    const change=()=>{setHover(undefined);refresh(n=>n+1);};
    const onMove=(event:MouseEvent)=>setHover(controller.current.rowAt(event.clientY));
    const leave=()=>setHover(undefined);
    const context=(event:MouseEvent)=>{
      const row=controller.current.rowAt(event.clientY);
      // Monaco can retain a selection ending at column 1 of the next line.
      // Keep the native menu, but suppress Comment for clicks outside a hunk.
      if(!row&&event.button===2){
        window.clearTimeout(restoreContext);
        restoreContext=window.setTimeout(()=>{
          restoreContext=undefined;
          updateAllowed();
        },0);
        allowed.set(false);
        return;
      }
      if(!row||row.removedIndex===undefined)return;
      const zone=zones.find(z=>z.chunk.id===row.chunkId);
      if(!zone)return;
      const selection=removedSelection(zone,doc);
      const target=selection&&row.line>=(selection.startLine??selection.line!)&&row.line<=selection.line!
        ?selection:commentRange(file.path,row,row)!;
      event.stopPropagation();
      const copy=selection?window.getSelection()?.toString():'';
      void showContextMenu(event,[{id:'comment',label:'Comment'},{id:'copy',label:'Copy',disabled:!copy}]).then(result=>{
        if(result==='comment')controller.current.open(target,true);
        if(result==='copy'&&copy)void window.revu.copyText(copy);
      });
    };
    node.addEventListener('mousemove',onMove);
    node.addEventListener('mouseleave',leave);
    node.addEventListener('contextmenu',context,true);
    const subscriptions=[action,editor.onDidChangeCursorSelection(updateSelection),editor.onDidScrollChange(change),
      editor.onDidLayoutChange(change),editor.onDidContentSizeChange(change)];
    updateSelection();
    change();
    return ()=>{
      window.clearTimeout(restoreContext);
      shading.clear();
      subscriptions.forEach(item=>item.dispose());
      node.removeEventListener('mousemove',onMove);
      node.removeEventListener('mouseleave',leave);
      node.removeEventListener('contextmenu',context,true);
    };
  },[doc,editor,zones,selectChunk]);

  useLayoutEffect(()=>{
    if(!reveal||(!zones.length&&doc.snapshot.chunks.length))return;
    const thread=reveal.threadId&&threads.find(item=>item.id===reveal.threadId);
    const row=thread&&thread.line?(thread.side==='LEFT'?doc.left:doc.right).get(thread.line):undefined;
    const id=row?.chunkId??reveal.chunkId;
    const zone=thread&&!id?undefined:zones.find(item=>item.chunk.id===id)??zones[0];
    const position=Math.min(editor.getModel()!.getLineCount(),row?.displayLine??zone?.line??1);
    const top=row?.removedIndex!==undefined&&zone?removedTop(editor,zone)+row.removedIndex*height
      :row?editor.getTopForLineNumber(position):zone?zoneTop(editor,zone):0;
    editor.setPosition({lineNumber:position,column:1});
    editor.setScrollTop(Math.max(0,top-(reveal.threadId||reveal.chunkId?layout.height/3:0)),monaco.editor.ScrollType.Immediate);
    selectChunk(zone?.chunk.id);
    if(thread){
      const {line,side,startLine,startSide}=thread;
      controller.current.open(thread.fileLevel?{path:file.path}:{path:file.path,line,side,startLine,startSide},false,thread.id);
    }
    onRevealed();
  },[reveal,doc,editor,zones,threads,onRevealed,selectChunk]);

  function finish(event:PointerEvent){
    if(!drag)return;
    const last=rowAt(event.clientY);
    const target=last&&commentRange(file.path,drag.first,last);
    setDrag(undefined);
    if(target)open(target,target.startLine?true:undefined);
  }
  return <div className="pr-comment-layer" style={{right:layout.verticalScrollbarWidth}}>
    <span className="pr-discussion-anchor" ref={anchor} style={{height}}/>
    {rows.map(({row,top})=>{
      const group=byLine.get(keyOf(row));
      const state=group?.some(t=>threadState(t)==='pending')?'pending':
        group?.some(t=>!t.resolved)?'unresolved':group?'resolved':undefined;
      const highlighted=mark?.line&&mark.side===row.side&&row.line>=(mark.startLine??mark.line)&&row.line<=mark.line;
      return <div key={keyOf(row)} className="pr-comment-row" style={{top,height}} data-selected={!!highlighted}>
        {row.removedIndex!==undefined&&<span className="pr-removed-number" style={{
          width:layout.lineNumbersLeft+layout.lineNumbersWidth,lineHeight:height+'px'}}>{row.line}</span>}
        <button type="button" className="pr-comment-glyph" aria-label={'Comment on '+(row.side==='LEFT'?'old':'new')+' line '+row.line}
          data-state={state} data-shown={hover===row||!!highlighted} style={{width:layout.glyphMarginWidth||height}}
          onPointerDown={event=>{
            if(event.button!==0)return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrag({first:row,target:commentRange(file.path,row,row)});
          }}
          onPointerMove={event=>{
            if(!drag)return;
            const last=rowAt(event.clientY);
            setDrag({first:drag.first,target:last&&commentRange(file.path,drag.first,last)});
          }}
          onPointerUp={finish} onLostPointerCapture={()=>setDrag(undefined)}
          onClick={event=>{if(!event.detail)open(commentRange(file.path,row,row)!);}}>
          <Icon name="prComment" size={Math.min(16,height-2)}/>
        </button>
      </div>;
    })}
  </div>;
}

export default function GitHubDiffEditor({doc,reveal,onRevealed,...props}:Props&ComponentProps<typeof ReadonlyEditor>){
  const {selectChunk}=useGitHubDiff();
  return <div className="staged-readonly-editor pr-diff-editor">
    {doc.snapshot.diffMessage&&<div className="pr-diff-notice" role="status">{doc.snapshot.diffMessage}
      <button onClick={()=>void window.revu.openExternal(doc.url+'/files')}>Open on GitHub</button>
    </div>}
    <div className="staged-readonly-model">
      <GitSnapshotEditor {...props} preview={doc.snapshot} onNavigateChunk={selectChunk} readOnlyMessage="Pull request changes are read-only."
        renderOverlay={(editor,zones)=><Comments editor={editor} zones={zones} doc={doc} reveal={reveal} onRevealed={onRevealed}/>}/>
    </div>
  </div>;
}
