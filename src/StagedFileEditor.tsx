import {Fragment,useLayoutEffect,useState,type ComponentProps,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import type {GitStagedPreview} from '../shared/gitStatus';
import type {Chunk} from '../shared/types';
import {markModifiedCharacters,monaco} from './editor';
import {trackChunkHover} from './chunkHover';
import DiffPreview from './DiffPreview';
import ReadonlyEditor from './ReadonlyEditor';
import StagedChunkActions from './StagedChunkActions';
import {useGitRefresh} from './useGitRefresh';
import {useStagedChunks} from './useStagedChunks';

export interface Zone {
  chunk:Chunk;
  line:number;
  lastCodeLine:number;
  node:HTMLDivElement;
  toolbar:HTMLDivElement;
  before?:HTMLDivElement;
}

export const snapshotToolbarHeight=32;

function textRows(text:string){
  return text?text.replace(/\r?\n$/,'').split('\n').length:0;
}

export function GitSnapshotEditor({preview,busy,onUnstage,readOnlyMessage,onRevealFirst,renderOverlay,onNavigateChunk,...props}:ComponentProps<typeof ReadonlyEditor>&{
  preview:Pick<GitStagedPreview,'text'|'chunks'|'deleted'>;busy?:boolean;onUnstage?:(chunk:Chunk)=>void;onRevealFirst?:()=>void;
  renderOverlay?:(editor:monaco.editor.IStandaloneCodeEditor,zones:Zone[])=>ReactNode;
  onNavigateChunk?:(id:string)=>void;
}){
  const {model,fontSize}=props;
  const staged=!!onUnstage;
  const [editor,setEditor]=useState<monaco.editor.IStandaloneCodeEditor|null>(null);
  const [zones,setZones]=useState<Zone[]>([]);
  useLayoutEffect(()=>{
    if(model.isDisposed())return;
    if(model.getValue()!==preview.text)model.setValue(preview.text);
    if(!editor||editor.getModel()!==model)return;

    const items:Zone[]=[];
    const handles:string[]=[];
    const marks:monaco.editor.IModelDeltaDecoration[]=[];
    const lineHeight=Math.round(fontSize*12/7);
    editor.changeViewZones(accessor=>{
      for(const chunk of preview.chunks){
        const line=Math.min(model.getLineCount(),Math.max(1,chunk.line));
        const node=document.createElement('div');
        node.className='inline-review '+chunk.kind;
        if(staged)node.dataset.stagedChunk=chunk.id;
        else node.dataset.commitChunk=chunk.id;
        const toolbar=document.createElement('div');
        toolbar.className='inline-review-toolbar';
        node.append(toolbar);
        let before:HTMLDivElement|undefined;
        let height=snapshotToolbarHeight;
        // Deleted files display the base version itself. Other removals need
        // a zone for lines that are absent from the displayed model.
        if(chunk.oldText&&!preview.deleted){
          before=document.createElement('div');
          before.className='inline-review-preview';
          node.append(before);
          height+=textRows(chunk.oldText)*lineHeight;
        }
        const boundary=Math.min(model.getLineCount(),Math.max(0,chunk.line-1));
        handles.push(accessor.addZone({afterLineNumber:boundary,heightInPx:height,domNode:node,suppressMouseDown:false}));
        const rows=textRows(preview.deleted?chunk.oldText:chunk.newText);
        items.push({chunk,line,lastCodeLine:line+rows-1,node,toolbar,before});
        if(rows){
          marks.push({range:new monaco.Range(line,1,Math.min(model.getLineCount(),line+rows-1),1),options:{
            isWholeLine:true,className:preview.deleted?'staged-deleted-line':'review-added-line',
            linesDecorationsClassName:preview.deleted?'staged-deleted-gutter':'review-gutter',
          }});
          if (!preview.deleted) markModifiedCharacters(model,chunk,marks);
        }
      }
    });
    const layout=()=>{
      for(const {toolbar} of items){
        toolbar.style.width=editor.getLayoutInfo().contentWidth+'px';
        toolbar.style.transform='translateX('+editor.getScrollLeft()+'px)';
      }
    };
    layout();setZones(items);
    const decorations=editor.createDecorationsCollection(marks);
    const resized=editor.onDidLayoutChange(layout);
    const hover=trackChunkHover(editor,line=>items.find(zone=>line>=zone.line&&line<=zone.lastCodeLine)?.node);
    const scrolled=editor.onDidScrollChange(event=>{if(event.scrollLeftChanged)layout();});
    return ()=>{
      resized.dispose();scrolled.dispose();hover.dispose();decorations.clear();
      editor.changeViewZones(accessor=>handles.forEach(zone=>accessor.removeZone(zone)));
    };
  },[editor,model,fontSize,preview,staged]);

  useLayoutEffect(()=>{
    if(!onRevealFirst||!editor||editor.getModel()!==model)return;
    const first=preview.chunks[0];
    if(first){
      editor.setPosition({lineNumber:Math.min(model.getLineCount(),first.line),column:1});
      const preceding=Math.min(model.getLineCount(),first.line-1);
      editor.setScrollTop(preceding?editor.getBottomForLineNumber(preceding):0,monaco.editor.ScrollType.Immediate);
    }
    onRevealFirst();
  },[onRevealFirst,editor,model,preview]);

  const navigate=(index:number,direction:-1|1)=>{
    if(!editor||!zones.length)return;
    const target=zones[(index+direction+zones.length)%zones.length];
    for(const zone of zones)zone.node.classList.toggle('active',zone===target);
    // Position the toolbar itself in view, even for a large group of deleted lines.
    editor.setPosition({lineNumber:target.line,column:1});
    onNavigateChunk?.(target.chunk.id);
    const top=target.chunk.line>model.getLineCount()
      ?editor.getBottomForLineNumber(target.line):editor.getTopForLineNumber(target.line,true);
    editor.setScrollTop(Math.max(0,top-editor.getLayoutInfo().height/3));
    editor.focus();
  };
  return <><ReadonlyEditor {...props} readOnlyMessage={readOnlyMessage} onMount={setEditor}/>
    {editor&&renderOverlay?.(editor,zones)}
    {zones.map(({chunk,toolbar,before},index)=><Fragment key={chunk.id}>
      {createPortal(<StagedChunkActions chunk={chunk} busy={busy} onUnstage={onUnstage}
        canNavigate={zones.length>1} onNavigate={direction=>navigate(index,direction)}/>,toolbar)}
      {before&&createPortal(<DiffPreview oldText={chunk.oldText} newText={chunk.newText}
        highlightChanges={chunk.kind==='modify'} showAfter={false}/>,before)}
    </Fragment>)}
  </>;
}

export default function StagedFileEditor({projectId,path,...editor}:ComponentProps<typeof ReadonlyEditor>&{
  projectId:string;path:string;onRevealFirst?:()=>void;
}){
  const {revision}=useGitRefresh(projectId);
  const {preview,readError,actionError,busy,unstage}=useStagedChunks(projectId,path,revision);
  const message=readError||preview?.reason;
  if(message||!preview)return <p className="sidebar-empty" role="status">{message||'Loading staged version…'}</p>;
  return <div className="staged-readonly-editor">
    {actionError&&<p className="git-error" role="alert">{actionError}</p>}
    <div className="staged-readonly-model"><GitSnapshotEditor {...editor} readOnlyMessage="The staged version is read-only."
      preview={preview} busy={busy} onUnstage={unstage}/></div>
  </div>;
}
