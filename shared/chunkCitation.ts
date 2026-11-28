import type {ConflictSnapshot, DiffSnapshot} from './citations';
import {codeLineCount} from './codeSource';
import type {ConflictChoice, ConflictItem} from './gitConflicts';
import type {Chunk, ReviewRecord} from './types';

type ReviewItem = Chunk | ReviewRecord;

function lineAt(text:string,offset:number) {
  let line = 1;
  for(let i=0;i<offset && i<text.length;i++) if(text.charCodeAt(i)===10) line++;
  return line;
}

function side(text:string,startLine:number) {
  return {text,startLine,lineCount:text ? codeLineCount(text) : 0};
}

export function diffCitation(path:string, language:string, baseline:string, working:string, item:ReviewItem):DiffSnapshot {
  const before=side(item.oldText,lineAt(baseline,item.oldStart));
  const after=side(item.newText,lineAt(working,item.start));
  const location=item.kind==='delete' ? before : after;
  return {customType:'cite_diff',path,language,kind:item.kind,
    reviewState:'decision' in item ? item.decision : 'pending', before,after,
    startLine:location.startLine,endLine:location.startLine+Math.max(0,location.lineCount-1)};
}

const choices:Record<ConflictChoice,NonNullable<ConflictSnapshot['choice']>> = {
  Current:'current',Incoming:'incoming',Both:'both',
};

export function conflictCitation(path:string,language:string,working:string,item:ConflictItem):ConflictSnapshot {
  const block='choice' in item ? item.original : item;
  const snapshotSide=({label,text}:{label:string;text:string})=>({label,text});
  return {customType:'cite_conflict',path,language,startLine:lineAt(working,item.start),
    endLine:lineAt(working,Math.max(item.start,item.end-1)),
    current:snapshotSide(block.current),incoming:snapshotSide(block.incoming),
    ...(block.base ? {base:snapshotSide(block.base)} : {}),
    ...('choice' in item ? {choice:choices[item.choice],result:working.slice(item.start,item.end)} : {})};
}

// A pending chunk receives a new ID on every diff refresh. Locate its current
// review item by both sides, using line anchors to disambiguate repeated edits.
export function findCitedChunk(snapshot:DiffSnapshot, baseline:string, working:string, items:ReviewItem[]) {
  const candidates=items.filter(item=>item.kind===snapshot.kind &&
    item.oldText===snapshot.before.text && item.newText===snapshot.after.text);
  // If neither coordinate survives, identical text elsewhere may belong to a
  // different chunk. Opening the file alone is safe in that case.
  const anchors=candidates.map(item=>({item,
    before:lineAt(baseline,item.oldStart)===snapshot.before.startLine,
    after:lineAt(working,item.start)===snapshot.after.startLine}));
  const exact=anchors.filter(entry=>entry.before&&entry.after);
  if(exact.length===1)return exact[0].item;
  const partial=anchors.filter(entry=>entry.before||entry.after);
  return partial.length===1 ? partial[0].item : undefined;
}
