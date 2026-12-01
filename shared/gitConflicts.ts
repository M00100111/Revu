export type ConflictChoice = 'Current' | 'Incoming' | 'Both';
export interface ConflictSide {
  label: string;
  marker: number;
  text: string;
}
export interface ConflictBlock {
  start: number;
  end: number;
  original: string;
  current: ConflictSide;
  incoming: ConflictSide;
  base?: ConflictSide;
}

interface Marker {start: number; end: number; label: string; width: number}

// Only the caller can establish that this is an unmerged Git file. Offsets
// include the actual line terminators so a choice and its Undo round trip.
export function parseConflictBlocks(text: string): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  let opening: Marker | undefined, base: Marker | undefined, separator: Marker | undefined;
  const markers = /^(<{7,}|\|{7,}|={7,}|>{7,})(?:[ \t]([^\r\n]*))?(?:\r?\n|$)/gm;
  for (const match of text.matchAll(markers)) {
    const sign = match[1][0];
    const marker = {start:match.index!, end:match.index! + match[0].length, label:match[2] ?? '', width:match[1].length};
    if (sign === '<') {
      opening = marker; base = separator = undefined;
      continue;
    }
    if (!opening || marker.width !== opening.width) continue;
    if (sign === '|' && !base && !separator) { base = marker; continue; }
    if (sign === '=' && !separator && !marker.label.trim()) { separator = marker; continue; }
    if (sign === '>' && separator) {
      blocks.push({
        start:opening.start, end:marker.end, original:text.slice(opening.start,marker.end),
        current:{marker:opening.start,label:opening.label,text:text.slice(opening.end,(base ?? separator).start)},
        incoming:{marker:separator.start,label:marker.label,text:text.slice(separator.end,marker.start)},
        ...(base ? {base:{marker:base.start,label:base.label,text:text.slice(base.end,separator.start)}} : {}),
      });
    }
    opening = base = separator = undefined;
  }
  return blocks;
}

export interface ResolvedConflict {
  id:string;
  start:number; end:number; original:ConflictBlock; choice:ConflictChoice;
}
export interface ConflictReview {
  text:string; blocks:ConflictBlock[]; records:ResolvedConflict[];
}
export function conflictReview(text:string):ConflictReview {
  return {text,blocks:parseConflictBlocks(text),records:[]};
}
export type ConflictItem = ConflictBlock | ResolvedConflict;
export function conflictItems(review:ConflictReview):ConflictItem[] {
  // A collapsed resolved block at the start of another block precedes it.
  return [...review.records,...review.blocks].sort((a,b)=>a.start-b.start || a.end-b.end);
}

export function conflictEdit(review:ConflictReview,item:ConflictItem,choice:ConflictChoice|'Undo') {
  const items=conflictItems(review), index=items.indexOf(item);
  if(index<0)return;
  const resolved='choice' in item;
  if(resolved!==(choice==='Undo'))return;
  const block=resolved?item.original:item;
  const replacement=choice==='Undo'?block.original:choice==='Both'?block.current.text+block.incoming.text:
    choice==='Current'?block.current.text:block.incoming.text;
  const text=review.text.slice(0,item.start)+replacement+review.text.slice(item.end);
  const delta=replacement.length-(item.end-item.start);
  const records:ResolvedConflict[]=[];
  for(const [i,entry] of items.entries()){
    if(i===index){
      if(choice!=='Undo')records.push({id:crypto.randomUUID(),start:item.start,end:item.start+replacement.length,original:block,choice});
    }else if('choice' in entry){
      records.push(i<index?entry:{...entry,start:entry.start+delta,end:entry.end+delta});
    }
  }
  return {replacement,review:{text,blocks:parseConflictBlocks(text),records}};
}

interface TextChange {rangeOffset:number;rangeLength:number;text:string}

// Editor edits carry pre-edit offsets. Edits made inside a resolved block
// belong to it for Undo. Edits on following lines stay outside its range.
export function updateConflictReview(review:ConflictReview,text:string,changes:readonly TextChange[]):ConflictReview {
  if(review.text===text)return review;
  const edits=[...changes].sort((a,b)=>b.rangeOffset-a.rangeOffset);
  const blocks=parseConflictBlocks(text);
  const records=review.records.map(record=>({...record}));
  for(const edit of edits){
    const a=edit.rangeOffset,b=a+edit.rangeLength,n=edit.text.length,delta=n-edit.rangeLength;
    // Adjacent choices can both be empty at the same offset. Give inserted
    // content to exactly one record, preserving their original document order.
    let owner=records.findIndex(r=>r.start===a && r.end===b && r.original.original===edit.text);
    if(owner<0)owner=records.findIndex(r=>r.start<=a && a<r.end || a===b && r.start===a && r.end===a);
    if(owner<0 && a===b && review.text[a-1]!=='\n')owner=records.findIndex(r=>r.end===a);
    records.forEach((record,i)=>{
      const {start,end}=record;
      if(i===owner){
        record.end=a+n+Math.max(0,end-b);
      }else if(end<a || end===a && (start!==end || owner<0 || i<owner)){
        return;
      }else if(start>=b){
        record.start+=delta;record.end+=delta;
      }else{
        // Preserve anchors for a block whose result is deleted as part of a
        // wider selection. Undo must not replace text belonging to a neighbour.
        record.start=start<a?start:a+n;
        record.end=record.start+Math.max(0,a-start)+Math.max(0,end-b);
      }
    });
  }
  return {text,blocks,records:records.filter(r=>!blocks.some(block=>block.start<r.end && block.end>r.start))};
}
