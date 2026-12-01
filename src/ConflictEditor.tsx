import {Fragment,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {conflictItems,type ConflictBlock,type ConflictItem,type ConflictReview} from '../shared/gitConflicts';
import ConflictActions from './ConflictActions';
import {monaco,type OpenFile} from './editor';
import {trackChunkHover} from './chunkHover';
import {conflictCitation} from '../shared/chunkCitation';
import type {CiteRequest} from '../shared/citations';
import './ConflictEditor.css';

interface Zone {
  item:ConflictItem;
  node:HTMLDivElement;
  toolbar:HTMLDivElement;
  preview?:HTMLDivElement;
  first:number;
  last:number;
}

function conflictSectionMarks(model:monaco.editor.ITextModel,block:ConflictBlock,offset:number){
  function section(name:'current'|'base'|'incoming',start:number,end:number){
    const first=model.getPositionAt(start-offset).lineNumber;
    const last=model.getPositionAt(end-offset-1).lineNumber;
    return {range:new monaco.Range(first,1,last,1),options:{isWholeLine:true,className:'conflict-section-'+name}};
  }
  const marks=[section('current',block.start,block.base?.marker??block.incoming.marker)];
  if(block.base)marks.push(section('base',block.base.marker,block.incoming.marker));
  marks.push(section('incoming',block.incoming.marker,block.end));
  return marks;
}

function OriginalConflict({block,editor,language,lineHeight}:{block:ConflictBlock;editor:monaco.editor.IStandaloneCodeEditor;language:string;lineHeight:number}){
  const host=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(!host.current)return;
    const font=editor.getOption(monaco.editor.EditorOption.fontInfo);
    const snapshot=monaco.editor.create(host.current,{
      value:block.original,language,readOnly:true,domReadOnly:true,ariaLabel:'Original conflict',
      fontFamily:font.fontFamily,fontSize:font.fontSize,lineHeight,automaticLayout:true,
      lineNumbers:'off',lineDecorationsWidth:0,glyphMargin:false,folding:false,minimap:{enabled:false},
      renderLineHighlight:'none',overviewRulerLanes:0,hideCursorInOverviewRuler:true,
      guides:{indentation:false},stickyScroll:{enabled:false},contextmenu:false,
      scrollBeyondLastLine:false,scrollBeyondLastColumn:0,
      scrollbar:{vertical:'hidden',horizontalScrollbarSize:10,handleMouseWheel:false},
    });
    const model=snapshot.getModel()!;
    model.updateOptions({tabSize:editor.getModel()?.getOptions().tabSize??2});
    snapshot.createDecorationsCollection(conflictSectionMarks(model,block,block.start));
    return ()=>snapshot.dispose();
  },[block,editor,language,lineHeight]);
  return <div ref={host} className="conflict-original" onPointerDown={event=>event.stopPropagation()} onMouseDown={event=>event.stopPropagation()}/>;
}

export default function ConflictEditor({editor,file,review,onCite,lineHeight,expandedRecords,onToggleDetails}:{
  editor:monaco.editor.IStandaloneCodeEditor;file:OpenFile;review:ConflictReview;onCite?:(request:CiteRequest)=>void;
  lineHeight:number;expandedRecords:ReadonlySet<string>;onToggleDetails:(id:string)=>void;
}){
  const [zones,setZones]=useState<Zone[]>([]);
  const model=file.model;
  useLayoutEffect(()=>{
    let handles:string[]=[],items:Zone[]=[];
    const decorations=editor.createDecorationsCollection();
    const hover=trackChunkHover(editor,line=>items.find(item=>line>=item.first&&line<=item.last)?.node);
    const layout=()=>{
      for(const {toolbar,preview} of items){
        toolbar.style.width=editor.getLayoutInfo().contentWidth+'px';
        toolbar.style.transform='translateX('+editor.getScrollLeft()+'px)';
        if(preview){preview.style.width=toolbar.style.width;preview.style.transform=toolbar.style.transform;}
      }
    };
    const render=()=>{
      items=[];hover.clear();
      const marks:monaco.editor.IModelDeltaDecoration[]=[];
      editor.changeViewZones(accessor=>{
        handles.forEach(id=>accessor.removeZone(id));handles=[];
        if(model.isDisposed()||editor.getModel()!==model)return;
        const lineAt=(offset:number)=>model.getPositionAt(offset).lineNumber;
        for(const item of conflictItems(review)){
          const resolved='choice' in item;
          const first=lineAt(item.start),last=lineAt(Math.max(item.start,item.end-1));
          const node=document.createElement('div');
          node.className='inline-review conflict-zone';
          node.dataset.conflictState=resolved?'resolved':'pending';
          const toolbar=document.createElement('div');toolbar.className='inline-review-toolbar';node.append(toolbar);
          let heightInPx=31;
          let preview:HTMLDivElement|undefined;
          if(resolved&&expandedRecords.has(item.id)){
            const original=item.original.original;
            const height=original.replace(/\r?\n$/,'').split('\n').length*lineHeight+10;
            preview=document.createElement('div');
            preview.style.height=height+'px';
            node.append(preview);
            heightInPx+=height;
          }
          handles.push(accessor.addZone({afterLineNumber:first-1,heightInPx,domNode:node,suppressMouseDown:false}));
          items.push({item,node,toolbar,preview,first,last});
          if(!resolved){
            marks.push(...conflictSectionMarks(model,item,0));
          }else if(item.end>item.start){
            marks.push({range:new monaco.Range(first,1,last,1),options:{
              isWholeLine:true,className:'review-reviewed-line',linesDecorationsClassName:'review-reviewed-gutter',
            }});
          }
        }
      });
      decorations.set(marks);layout();setZones(items);
    };
    render();
    const changed=editor.onDidChangeModel(render);
    const resized=editor.onDidLayoutChange(layout);
    const scroll=editor.onDidScrollChange(e=>{if(e.scrollLeftChanged)layout();});
    return ()=>{
      changed.dispose();resized.dispose();scroll.dispose();hover.dispose();decorations.clear();
      editor.changeViewZones(accessor=>handles.forEach(id=>accessor.removeZone(id)));
    };
  },[editor,model,review,lineHeight,expandedRecords]);

  function navigate(index:number,step:number){
    if(zones.length<2)return;
    const zone=zones[(index+step+zones.length)%zones.length];
    editor.setPosition({lineNumber:zone.first,column:1});
    editor.setScrollTop(Math.max(0,editor.getTopForLineNumber(zone.first,true)-editor.getLayoutInfo().height/3));
    zone.toolbar.querySelector<HTMLButtonElement>('button:last-child')?.focus({preventScroll:true});
  }
  const citeUnavailable=()=>file.dirty||file.saving||file.syncing||!!(file.reason||file.syncError);
  function cite(item:ConflictItem) {
    if(!onCite||citeUnavailable()||file.conflict!==review||editor.getModel()!==model||
      model.getValue()!==review.text||!conflictItems(review).includes(item))return;
    onCite({projectId:file.project.id,path:file.path,selection:conflictCitation(file.path,model.getLanguageId(),review.text,item)});
  }
  return <>{zones.map(({item,toolbar,preview,first},i)=><Fragment key={'choice' in item?item.id:i}>
    {createPortal(<ConflictActions file={file} review={review} item={item} line={first}
    expandedRecords={expandedRecords} onToggleDetails={onToggleDetails}
    beforeActions={onCite&&<button type="button" className="chunk-cite-button" disabled={citeUnavailable()} onClick={()=>cite(item)}>Cite</button>}>
    <button type="button" className="action-nav" disabled={zones.length<2} onClick={()=>navigate(i,-1)}>Prev</button>
    <button type="button" className="action-nav" disabled={zones.length<2} onClick={()=>navigate(i,1)}>Next</button>
  </ConflictActions>,toolbar)}
    {preview&&'choice' in item&&createPortal(<OriginalConflict block={item.original} editor={editor} language={model.getLanguageId()} lineHeight={lineHeight}/>,preview)}
  </Fragment>)}</>;
}
