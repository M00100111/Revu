import {referenceText,type DraftSelection} from '../shared/citations';
import type {CitationClipboard} from '../shared/citationClipboard';

// Keep the snapshot attached to its occurrence, including when the same
// location is pasted over a different snapshot with identical visible text.
export function replaceDraftRange(items:DraftSelection[],start:number,end:number,text:string,inserted:DraftSelection[]){
  const delta=text.length-(end-start);
  const before=items.filter(item=>item.offset+referenceText(item.path,item).length<=start);
  const after=items.filter(item=>item.offset>=end).map(item=>({...item,offset:item.offset+delta}));
  return [...before,...inserted.map(item=>({...item,offset:start+item.offset})),...after];
}

export function pastedCitationDraft(clip:CitationClipboard,targetRoot:string){
  if(clip.sourceRoot===targetRoot)return {text:clip.text,items:clip.items};
  const base=clip.sourceRoot.replaceAll('\\','/').replace(/\/$/,'');
  let cursor=0,text='';
  const items:DraftSelection[]=[];
  for(const item of clip.items){
    text+=clip.text.slice(cursor,item.offset);
    const path=/^(?:[a-z]:[\\/]|[\\/])/i.test(item.path)?item.path:base+'/'+item.path;
    items.push({...item,path,offset:text.length});
    text+=referenceText(path,item);
    cursor=item.offset+referenceText(item.path,item).length;
  }
  return {text:text+clip.text.slice(cursor),items};
}
