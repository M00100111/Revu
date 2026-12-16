import Editor from '@monaco-editor/react';
import { createPortal } from 'react-dom';
import { Fragment, useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { Chunk, ReviewRecord } from '../shared/types';
import { markModifiedCharacters, monaco, type OpenFile } from './editor';
import { reviewItems, ReviewActions, PinActions, type ActionHandler,type PinActionHandler } from './ReviewActions';
import DiffPreview from './DiffPreview';
import {trackChunkHover} from './chunkHover';
import type {PinPlacement} from '../shared/pinLayout';
import type {CiteRequest,DiffSnapshot} from '../shared/citations';
import {diffCitation,findCitedChunk} from '../shared/chunkCitation';
import {chunkCommand} from '../shared/gitStatus';
import StageChunkPrompt,{stageUnavailable,type StageChunkSelection} from './StageChunkPrompt';
import ConflictEditor from './ConflictEditor';

const EDITOR_FONT="'Cascadia Code', Consolas, 'Courier New', monospace";
const noPins:PinPlacement[]=[];
type Portal={toolbarNode:HTMLElement;previewNode?:HTMLElement;item:Chunk|ReviewRecord|PinPlacement};
export type ReviewRevealMode='show'|'sync';

// Monaco hides off-screen zones and only reads minWidthInPx when adding a zone.
// Measure all visible preview text in one layout pass before registering the zones.
function measurePreviews(items:(Chunk|ReviewRecord)[],expanded:ReadonlySet<string>,pin:PinPlacement|undefined,
  wrapWidth:number|undefined,fontSize:number,lineHeight:number){
  const host=document.createElement('div');
  host.className='diff-preview';
  host.style.cssText='position:fixed;top:0;left:0;visibility:hidden;pointer-events:none';
  host.style.setProperty('--editor-font-size',fontSize+'px');
  host.style.setProperty('--editor-line-height',lineHeight+'px');
  if(wrapWidth!==undefined){
    host.classList.add('wrap');
    host.style.width=wrapWidth+'px';
  }
  const measure=(text:string)=>{
    const pre=document.createElement('pre');
    pre.textContent=text;
    host.append(pre);
    return pre;
  };
  const previews=new Map<Chunk|ReviewRecord,{before:HTMLElement;after?:HTMLElement;prefix?:HTMLElement;marked?:HTMLElement}>();
  for(const item of items){
    const record='decision' in item;
    const focus=pin?.chunkId===item.id?pin.oldRows:undefined;
    if(record?!expanded.has(item.id)&&!focus:!item.oldText)continue;
    const lines=focus?item.oldText.split(/\r?\n/):undefined;
    previews.set(item,{
      before:measure(item.oldText),after:record?measure(item.newText):undefined,
      prefix:focus&&lines?measure(lines.slice(0,focus.start).join('\n')+(focus.start?'\n':'')):undefined,
      marked:focus&&lines?measure(lines.slice(focus.start,focus.end+1).join('\n')+'\n'):undefined,
    });
  }
  if(previews.size)document.body.append(host);
  const sizes=new Map<Chunk|ReviewRecord,{height:number;width:number;markerTop:number;markerHeight:number}>();
  for(const [item,{before,after,prefix,marked}] of previews){
    sizes.set(item,{height:before.offsetHeight+(after?.offsetHeight??0),
      width:wrapWidth===undefined?Math.max(before.scrollWidth,after?.scrollWidth??0):0,
      markerTop:prefix?.offsetHeight??0,markerHeight:marked?.offsetHeight??0});
  }
  host.remove();
  return sizes;
}

export default function EditorArea({selectedChunkId,file,dark,editorRef,tick,onAction,onReviewReveal,expandedRecords,onToggleReviewPreview,reveal,fontSize,pins=noPins,keptIds,onPinAction,onPinSource,readOnly=false,onCite,onStageFinished}:{
  file:OpenFile;dark:boolean;editorRef:MutableRefObject<monaco.editor.IStandaloneCodeEditor|null>;
  tick:number;onAction:ActionHandler;onReviewReveal:(itemId:string,mode:ReviewRevealMode)=>void;
  expandedRecords:ReadonlySet<string>;onToggleReviewPreview:(itemId:string)=>void;
  selectedChunkId?:string;
  reveal?:{line:number;lastLine?:number;href?:string;pinId?:string;diff?:DiffSnapshot};fontSize:number;pins?:PinPlacement[];keptIds:ReadonlySet<string>;readOnly?:boolean;onCite?:(request:CiteRequest)=>void;
  onPinAction:PinActionHandler;onPinSource:(pin:PinPlacement)=>void;
  onStageFinished?:(file:OpenFile,error?:string)=>void;
}){
  const [editor,setEditor]=useState<monaco.editor.IStandaloneCodeEditor|null>(null);
  const [stageSelection,setStageSelection]=useState<StageChunkSelection|null>(null);
  const closeStagePrompt=useCallback(()=>setStageSelection(null),[]);
  useEffect(closeStagePrompt,[file.id,closeStagePrompt]);
  const workingChunks=!!onStageFinished && !readOnly && file.project.git && !file.conflict;
  useEffect(()=>{
    if(!editor||!onCite)return;
    const action=editor.addAction({id:'revu.cite',label:'Cite',precondition:'editorHasSelection',contextMenuGroupId:'navigation',contextMenuOrder:1,run:instance=>{
      const range=instance.getSelection();if(!range||range.isEmpty()||instance.getModel()!==file.model)return;
      const wholeLines=range.startColumn===1&&(range.endColumn===1||range.endColumn===file.model.getLineMaxColumn(range.endLineNumber));
      onCite({projectId:file.project.id,path:file.path,selection:{path:file.path,startLine:range.startLineNumber,startColumn:range.startColumn,endLine:range.endLineNumber,endColumn:range.endColumn,text:file.model.getValueInRange(range),language:file.model.getLanguageId(),wholeLines}});
    }});return ()=>action.dispose();
  },[editor,file.model,file.project.id,file.path,onCite]);
  const [portals,setPortals]=useState<Portal[]>([]);
  const lastReveal=useRef<typeof reveal>(undefined);
  const actionRef=useRef(onAction); actionRef.current=onAction;
  const editorLineHeight=Math.round(fontSize*12/7);
  const wrap=file.model.getLanguageId()==='markdown';
  const requestedPin=reveal?.pinId?pins.find(pin=>pin.id===reveal.pinId):reveal?.href?pins.find(pin=>pin.reference.href===reveal.href):undefined;
  useEffect(()=>()=>{editorRef.current=null;},[editorRef]);
  useEffect(()=>{
    if(!editor)return;
    let zones:string[]=[];
    let toolbarNodes:HTMLElement[]=[];
    let hitRegions:{first:number;last:number;node:HTMLElement}[]=[];
    const hover=trackChunkHover(editor,line=>hitRegions.find(region=>line>=region.first&&line<=region.last)?.node);
    const decorations=editor.createDecorationsCollection();
    const selectionDecorations=editor.createDecorationsCollection();
    const renderSelection=()=>{
      if(editor.getModel()!==file.model){selectionDecorations.clear();return;}
      selectionDecorations.set((editor.getSelections()??[]).filter(selection=>!selection.isEmpty()).map(range=>({
        range,options:{inlineClassName:'review-selected-text'},
      })));
    };
    const layoutToolbars=()=>{
      const width=editor.getLayoutInfo().contentWidth;
      const offset=editor.getScrollLeft();
      for(const toolbar of toolbarNodes){
        toolbar.style.width=width+'px';
        toolbar.style.transform=`translateX(${offset}px)`;
      }
    };
    const previewWidth=()=>{
      const layout=editor.getLayoutInfo();
      return wrap?Math.max(1,layout.contentWidth-layout.verticalScrollbarWidth-2):undefined;
    };
    let wrapWidth=previewWidth();
    const render=()=>{
      const nextPortals:Portal[]=[];
      const items=editor.getModel()===file.model?reviewItems(file):[];
      const sizes=measurePreviews(items,expandedRecords,requestedPin,wrapWidth,fontSize,editorLineHeight);
      const scrollPadding=editor.getLayoutInfo().verticalScrollbarWidth+2;
      editor.changeViewZones(accessor=>{
        hover.clear();hitRegions=[];
        zones.forEach(id=>accessor.removeZone(id));zones=[];
        if(editor.getModel()!==file.model){decorations.clear();return;}
        const marks:monaco.editor.IModelDeltaDecoration[]=[];
        const addZone=(node:HTMLElement,afterLineNumber:number,height:number,minWidthInPx=0)=>{
          node.style.overflow='hidden';
          zones.push(accessor.addZone({afterLineNumber,heightInPx:height,minWidthInPx,domNode:node,suppressMouseDown:false}));
        };
        for(const pin of pins){
          if(pin.chunkId!==undefined)continue;
          const node=document.createElement('div');node.className='inline-review pin';
          const toolbar=document.createElement('div');toolbar.className='inline-review-toolbar';node.append(toolbar);
          nextPortals.push({toolbarNode:toolbar,item:pin});
          addZone(node,pin.line-1,32);
          hitRegions.push({first:pin.line,last:pin.lastLine,node});
          marks.push({range:new monaco.Range(pin.line,1,pin.lastLine,1),options:{
            isWholeLine:true,className:'code-pin-line',linesDecorationsClassName:'code-pin-gutter',
          }});
        }
        for(const item of items){
          const position=file.model.getPositionAt(item.start);
          const line=Math.max(1,Math.min(file.model.getLineCount(),position.lineNumber));
          const record='decision' in item?item:null;
          const node=document.createElement('div');node.className='inline-review '+item.kind+(record?' reviewed':'');
          if(workingChunks)node.dataset.chunkId=item.id;
          if(item.end>item.start){
            const end=file.model.getPositionAt(item.end);
            hitRegions.push({first:line,last:Math.max(line,end.lineNumber-(end.column===1?1:0)),node});
          }
          const toolbar=document.createElement('div');toolbar.className='inline-review-toolbar';node.append(toolbar);
          const size=sizes.get(item);
          let preview:HTMLElement|undefined;
          if(size){
            preview=document.createElement('div');preview.className='inline-review-preview';
            if(wrapWidth!==undefined)preview.style.width=wrapWidth+'px';
            preview.addEventListener('mousedown',event=>event.stopPropagation());
            preview.addEventListener('pointerdown',event=>event.stopPropagation());
            node.append(preview);
            if(size.markerHeight){
              const marker=document.createElement('div');marker.className='code-pin-old-marker';
              marker.style.top=size.markerTop+'px';
              marker.style.height=size.markerHeight+'px';preview.append(marker);
            }
          }
          nextPortals.push({toolbarNode:toolbar,previewNode:preview,item});
          const height=32+(size?.height??0);
          const atEOF=item.start===file.model.getValueLength()&&position.column>1;
          addZone(node,atEOF?line:line-1,height,size?.width?size.width+scrollPadding:0);
          if(record){
            if(item.end>item.start){
              const end=file.model.getPositionAt(item.end);
              const endLine=end.column===1?end.lineNumber-1:end.lineNumber;
              marks.push({range:new monaco.Range(line,1,Math.max(line,endLine),1),options:{
                isWholeLine:true,className:'review-reviewed-line',linesDecorationsClassName:'review-reviewed-gutter',
              }});
            }
          }else if(item.newText){
            const end=file.model.getPositionAt(item.end);
            const endLine=item.end>item.start&&end.column===1?end.lineNumber-1:end.lineNumber;
            marks.push({range:new monaco.Range(line,1,Math.max(line,endLine),1),options:{
              isWholeLine:true,className:'review-added-line',linesDecorationsClassName:'review-gutter',
            }});
            markModifiedCharacters(file.model,item,marks);
          }
        }
        decorations.set(marks);
      });
      toolbarNodes=nextPortals.map(portal=>portal.toolbarNode);
      layoutToolbars();
      setPortals(nextPortals);
    };
    render();renderSelection();
    const subscription=editor.onDidChangeModel(()=>{render();renderSelection();});
    const selectionSubscription=editor.onDidChangeCursorSelection(renderSelection);
    const scrollSubscription=editor.onDidScrollChange(event=>{
      if(event.scrollLeftChanged)layoutToolbars();
    });
    const layoutSubscription=editor.onDidLayoutChange(()=>{
      const width=previewWidth();
      if(width!==wrapWidth){wrapWidth=width;render();}
      else layoutToolbars();
    });
    return ()=>{
      subscription.dispose();selectionSubscription.dispose();scrollSubscription.dispose();layoutSubscription.dispose();hover.dispose();
      decorations.clear();selectionDecorations.clear();
      editor.changeViewZones(accessor=>zones.forEach(id=>accessor.removeZone(id)));
    };
  },[editor,file.id,file.chunks,file.records,file.version,workingChunks,expandedRecords,fontSize,editorLineHeight,wrap,pins,requestedPin]);
  useEffect(()=>{
    for(const portal of portals)portal.toolbarNode.parentElement?.classList.toggle('active',portal.item.id===selectedChunkId);
  },[portals,selectedChunkId]);
  useEffect(()=>{
    if(!editor||!reveal||lastReveal.current===reveal)return;
    const go=()=>{
      if(editor.getModel()!==file.model||lastReveal.current===reveal)return;
      if(reveal.diff){
        if(file.computing || file.syncing)return;
        const item=!file.conflict&&!file.diffError&&!file.syncError&&findCitedChunk(reveal.diff,file.baseline,file.model.getValue(),reviewItems(file));
        if(item){
          const portal=portals.find(entry=>entry.item===item);
          if(!portal?.toolbarNode.isConnected)return;
          const position=file.model.getPositionAt(item.start);
          editor.setPosition(position);
          editor.revealLineInCenter(position.lineNumber);
          for(const entry of portals)entry.toolbarNode.parentElement?.classList.toggle('active',entry===portal);
        }
        lastReveal.current=reveal;
        return;
      }
      const pin=requestedPin;
      if((reveal.href||reveal.pinId)&&!pin)return;
      const line=Math.max(1,Math.min(pin?.line??reveal.line,file.model.getLineCount()));
      editor.revealLineInCenter(line);editor.setPosition({lineNumber:line,column:1});
      if(reveal.lastLine!==undefined){const last=Math.max(line,Math.min(reveal.lastLine,file.model.getLineCount()));editor.setSelection(new monaco.Range(line,1,last,file.model.getLineMaxColumn(last)));editor.focus();}
      if(pin){
        const id=pin.chunkId??pin.id;
        const portal=portals.find(item=>item.item.id===id);
        if(!portal?.toolbarNode.isConnected)return;
        for(const entry of portals)entry.toolbarNode.parentElement?.classList.toggle('active',entry===portal);
        if(pin.oldRows&&portal.previewNode){
          const target=portal.previewNode.querySelector('.code-pin-old-marker')??portal.previewNode;
          const top=target.getBoundingClientRect().top-(editor.getDomNode()?.getBoundingClientRect().top??0);
          editor.setScrollTop(editor.getScrollTop()+top-editor.getLayoutInfo().height/2);
        }
      }
      lastReveal.current=reveal;
    };
    const changed=editor.onDidChangeModel(go);go();
    return()=>changed.dispose();
  },[editor,file.id,reveal,requestedPin,portals,tick,editorLineHeight]);
  const revealItem=(itemId:string,line:number,mode:ReviewRevealMode='show')=>{
    if(!editor)return;
    editor.revealLineInCenter(line);editor.setPosition({lineNumber:line,column:1});editor.focus();
    for(const portal of portals)portal.toolbarNode.parentElement?.classList.toggle('active',portal.item.id===itemId);
    onReviewReveal(itemId,mode);
  };
  function citeChunk(item:Chunk|ReviewRecord){
    if(!onCite||stageUnavailable(file)||!reviewItems(file).includes(item))return;
    const selection=diffCitation(file.path,file.model.getLanguageId(),file.baseline,file.model.getValue(),item);
    onCite({projectId:file.project.id,path:file.path,selection});
  }
  return <><Editor path={file.model.uri.toString()} theme={dark?'revu-dark':'revu-light'}
    keepCurrentModel saveViewState
    onMount={instance=>{editorRef.current=instance;setEditor(instance);}}
    loading={<div className="editor-loading">Opening editor…</div>}
    options={{
      automaticLayout:true,fontFamily:EDITOR_FONT,fontSize,lineHeight:editorLineHeight,padding:{top:0,bottom:24},minimap:{enabled:false},
      scrollBeyondLastLine:false,smoothScrolling:true,renderLineHighlight:'line',
      overviewRulerLanes:0,hideCursorInOverviewRuler:true,lineNumbersMinChars:4,
      glyphMargin:false,folding:true,tabSize:2,stickyScroll:{enabled:false},
      wordWrap:wrap?'on':'off',readOnly,
    }}/>
    {portals.map(({toolbarNode,previewNode,item})=>'reference' in item
      ? createPortal(<PinActions pin={item} kept={keptIds.has(item.id)} onAction={onPinAction} onSource={onPinSource}
        onReveal={()=>revealItem(item.id,item.line)}/>,toolbarNode,item.id):<Fragment key={item.id}>
      {createPortal(<ReviewActions file={file} item={item} onAction={(...args)=>actionRef.current(...args)}
        chunkActions={workingChunks&&<>
          {(!('decision' in item)||item.decision==='accepted')&&
          <button type="button" className="chunk-stage-button" title={chunkCommand} disabled={!!stageSelection||stageUnavailable(file)}
            onClick={event=>{
              if(stageUnavailable(file)||!file.baselineHash)return;
              setStageSelection({file,anchor:event.currentTarget,request:{indexHash:file.baselineHash,diskHash:file.synced.hash,chunk:{...item}}});
            }}>Stage</button>}
          {onCite&&<button type="button" className="chunk-cite-button" disabled={stageUnavailable(file)}
            onClick={()=>citeChunk(item)}>Cite</button>}
        </>}
        onReveal={()=>revealItem(item.id,file.model.getPositionAt(item.start).lineNumber)}
        detailsExpanded={'decision' in item&&expandedRecords.has(item.id)}
        onToggleDetails={'decision' in item?()=>onToggleReviewPreview(item.id):undefined}
        navigationDisabled={file.chunks.length+file.records.length<=1} onNavigate={direction=>{
          const items=reviewItems(file);
          const index=items.findIndex(entry=>entry.id===item.id);
          if(index<0)return;
          const target=items[(index+direction+items.length)%items.length];
          revealItem(target.id,file.model.getPositionAt(target.start).lineNumber,'sync');
        }}/>,toolbarNode)}
      {previewNode&&createPortal(<DiffPreview oldText={item.oldText} newText={item.newText} wrap={wrap}
        showAfter={'decision' in item} highlightChanges={item.kind==='modify'}/>,previewNode)}
    </Fragment>)}
    {!readOnly&&editor&&file.conflict&&<ConflictEditor editor={editor} file={file} review={file.conflict} onCite={onCite}
      lineHeight={editorLineHeight} expandedRecords={expandedRecords} onToggleDetails={onToggleReviewPreview}/>}
    {stageSelection?.file===file&&onStageFinished&&!file.conflict&&<StageChunkPrompt selection={stageSelection}
      toolbar={portals.find(portal=>portal.item.id===stageSelection.request.chunk.id)?.toolbarNode}
      onClose={closeStagePrompt} onFinished={onStageFinished}/>}
  </>;
}
