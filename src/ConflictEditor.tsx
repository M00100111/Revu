import {useLayoutEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import {conflictEdit,conflictItems,type ConflictChoice,type ConflictItem,type ConflictReview} from '../shared/gitConflicts';
import {monaco,type OpenFile} from './editor';
import {conflictCitation} from '../shared/chunkCitation';
import type {CiteRequest} from '../shared/citations';
import './ConflictEditor.css';

interface Zone {
  item:ConflictItem;
  node:HTMLDivElement;
  toolbar:HTMLDivElement;
  first:number;
  last:number;
}
const choices:ConflictChoice[]=['Current','Incoming','Both'];

export default function ConflictEditor({editor,file,review,onCite}:{
  editor:monaco.editor.IStandaloneCodeEditor;file:OpenFile;review:ConflictReview;onCite?:(request:CiteRequest)=>void;
}){
  const [zones,setZones]=useState<Zone[]>([]);
  const model=file.model;
  useLayoutEffect(()=>{
    let handles:string[]=[],items:Zone[]=[];
    const decorations=editor.createDecorationsCollection();
    let hovered:HTMLElement|undefined;
    const setHovered=(next?:HTMLElement)=>{
      if(hovered===next)return;
      hovered?.classList.remove('chunk-hovered');next?.classList.add('chunk-hovered');hovered=next;
    };
    const layout=()=>{
      for(const {toolbar} of items){
        toolbar.style.width=editor.getLayoutInfo().contentWidth+'px';
        toolbar.style.transform='translateX('+editor.getScrollLeft()+'px)';
      }
    };
    const render=()=>{
      items=[];setHovered();
      const marks:monaco.editor.IModelDeltaDecoration[]=[];
      editor.changeViewZones(accessor=>{
        handles.forEach(id=>accessor.removeZone(id));handles=[];
        if(model.isDisposed()||editor.getModel()!==model)return;
        const lineAt=(offset:number)=>model.getPositionAt(offset).lineNumber;
        const section=(name:string,label:string,start:number,end:number)=>{
          const first=lineAt(start),last=lineAt(Math.max(start,end-1));
          marks.push({range:new monaco.Range(first,1,last,1),options:{
            isWholeLine:true,className:'conflict-section-'+name.toLowerCase(),
          }});
          // Leave the real marker lines editable. Label each side without
          // changing the model text, syntax tokens or clipboard contents.
          marks.push({range:new monaco.Range(first,1,first,1),options:{
            before:{content:(label?name+' · '+label:name)+'  ',inlineClassName:'conflict-side-label'},
            showIfCollapsed:true,
          }});
        };
        for(const item of conflictItems(review)){
          const resolved='choice' in item;
          const first=lineAt(item.start),last=lineAt(Math.max(item.start,item.end-1));
          const node=document.createElement('div');
          node.className='inline-review conflict-zone';
          node.dataset.conflictState=resolved?'resolved':'pending';
          const toolbar=document.createElement('div');toolbar.className='inline-review-toolbar';node.append(toolbar);
          handles.push(accessor.addZone({afterLineNumber:first-1,heightInPx:31,domNode:node,suppressMouseDown:false}));
          items.push({item,node,toolbar,first,last});
          if(!resolved){
            section('Current',item.current.label,item.start,item.base?.marker??item.incoming.marker);
            if(item.base)section('Base',item.base.label,item.base.marker,item.incoming.marker);
            section('Incoming',item.incoming.label,item.incoming.marker,item.end);
          }
        }
      });
      decorations.set(marks);layout();setZones(items);
    };
    render();
    const changed=editor.onDidChangeModel(render);
    const resized=editor.onDidLayoutChange(layout);
    const scroll=editor.onDidScrollChange(e=>{if(e.scrollLeftChanged)layout();if(e.scrollTopChanged)setHovered();});
    const move=editor.onMouseMove(({target})=>{
      const line=target.position?.lineNumber;
      const zone=target.element?.closest<HTMLElement>('.conflict-zone');
      setHovered(zone??(line===undefined?undefined:items.find(item=>line>=item.first&&line<=item.last)?.node));
    });
    const leave=editor.onMouseLeave(()=>setHovered());
    return ()=>{
      changed.dispose();resized.dispose();scroll.dispose();move.dispose();leave.dispose();decorations.clear();
      editor.changeViewZones(accessor=>handles.forEach(id=>accessor.removeZone(id)));
    };
  },[editor,model,review]);

  function apply(item:ConflictItem,choice:ConflictChoice|'Undo'){
    if(file.conflict!==review || file.saving || file.syncing || file.reason || model.isDisposed() || editor.getModel()!==model)return;
    if(model.getValue()!==review.text)return;
    const edit=conflictEdit(review,item,choice);
    if(!edit)return;
    const start=model.getPositionAt(item.start),end=model.getPositionAt(item.end);
    // The synchronous model change listener sees the new records along with
    // the new text. It updates dirty state exactly like an ordinary edit.
    file.conflict=edit.review;
    model.pushStackElement();
    try{model.pushEditOperations([],[{range:monaco.Range.fromPositions(start,end),text:edit.replacement}],()=>null);}
    finally{
      if(model.getValue()===review.text)file.conflict=review;
      model.pushStackElement();
    }
  }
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
  return <>{zones.map(({item,toolbar},i)=>createPortal(<div className="review-actions conflict-actions">
    <span className="review-state">{'choice' in item?'Resolved · '+item.choice:'Conflict'}</span>
    {onCite&&<button type="button" className="chunk-cite-button" disabled={citeUnavailable()} onClick={()=>cite(item)}>Cite</button>}
    <span className="conflict-toolbar-space"/>
    {('choice' in item?['Undo'] as const:choices).map(action=><button type="button" key={action}
      disabled={file.saving||file.syncing||!!file.reason} onClick={()=>apply(item,action)}>{action}</button>)}
    <button type="button" className="action-nav" disabled={zones.length<2} onClick={()=>navigate(i,-1)}>Prev</button>
    <button type="button" className="action-nav" disabled={zones.length<2} onClick={()=>navigate(i,1)}>Next</button>
  </div>,toolbar,i))}</>;
}
