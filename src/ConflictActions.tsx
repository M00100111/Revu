import type {ReactNode} from 'react';
import {conflictEdit,type ConflictChoice,type ConflictItem,type ConflictReview} from '../shared/gitConflicts';
import type {OpenFile} from './editor';

const choices:ConflictChoice[]=['Current','Incoming','Both'];

export default function ConflictActions({file,review,item,line,onReveal,expandedRecords,onToggleDetails,beforeActions,children}:{
  file:OpenFile;review:ConflictReview;item:ConflictItem;line:number;onReveal?:()=>void;
  expandedRecords:ReadonlySet<string>;onToggleDetails:(id:string)=>void;
  beforeActions?:ReactNode;children?:ReactNode;
}){
  const resolved='choice' in item;
  const label=resolved?'Resolved · '+item.choice:'Conflict';
  const disabled=!!(file.saving||file.syncing||file.reason||file.syncError);
  function apply(action:ConflictChoice|'Undo'){
    const model=file.model;
    if(file.conflict!==review||file.saving||file.syncing||file.reason||file.syncError||model.isDisposed()||model.getValue()!==review.text)return;
    const edit=conflictEdit(review,item,action);
    if(!edit)return;
    const start=model.getPositionAt(item.start),end=model.getPositionAt(item.end);
    const range={startLineNumber:start.lineNumber,startColumn:start.column,endLineNumber:end.lineNumber,endColumn:end.column};
    // The model listener needs the new records when it publishes the text change.
    file.conflict=edit.review;
    model.pushStackElement();
    try{model.pushEditOperations([],[{range,text:edit.replacement}],()=>null);}
    finally{
      if(model.getValue()===review.text)file.conflict=review;
      model.pushStackElement();
    }
  }
  const lineLabel=<span className="review-line">L{line}</span>;
  const heading=resolved?<button type="button" className="review-state review-record-toggle"
    aria-expanded={expandedRecords.has(item.id)} onClick={()=>onToggleDetails(item.id)}>{label}</button>
    :<span className="review-state">{label}</span>;
  return <div className={'review-actions conflict-actions'+(resolved?' reviewed':'')}>
    {heading}{lineLabel}
    {onReveal?<button type="button" className="review-jump-space" title="Go to code" aria-label="Go to code" onClick={onReveal}/>
      :<span className="conflict-toolbar-space"/>}
    {beforeActions}
    {(resolved?['Undo'] as const:choices).map(action=><button type="button" key={action} data-action={action}
      disabled={disabled} onClick={()=>apply(action)}>{action}</button>)}
    {children}
  </div>;
}
