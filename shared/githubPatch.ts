import type {Chunk} from './types';
import type {CommentTarget,DiffSide,PullDiffFile} from './githubChanges';
import type {GitFileSnapshot} from './gitCommitPreview';

export interface PatchLine {
  side:DiffSide;
  line:number;
  hunk:number;
  chunkId?:string;
  // Old rows in a modified file live in a view zone, not the Monaco model.
  removedIndex?:number;
  displayLine:number;
}
export interface ParsedPatch {
  snapshot:GitFileSnapshot;
  left:Map<number,PatchLine>;
  right:Map<number,PatchLine>;
  removed:Map<string,PatchLine[]>;
}

export function commentRange(path:string,a:PatchLine,b:PatchLine):CommentTarget|undefined {
  if(a.side!==b.side||a.hunk!==b.hunk)return;
  const [start,end]=a.line<=b.line?[a,b]:[b,a];
  return {path,line:end.line,side:end.side,...(start===end||start.line===end.line?{}:{startLine:start.line,startSide:start.side})};
}

const withoutEnd=(s:string)=>s.replace(/\r?\n$/,'').replace(/\r$/,'');
const rows=(s:string)=>s.match(/[^\n]*\n|[^\n]+$/g)??[];

// The remote patch defines every change and every eligible comment line. The blob
// supplies unchanged context and exact offsets, never a second locally computed diff.
export function parseGitHubPatch(path:string,file:PullDiffFile):ParsedPatch {
  const {text,deleted,patch,reason}=file;
  const snapshot:GitFileSnapshot={path,text,deleted,chunks:[]};
  const unavailable=(message='Diff unavailable'):ParsedPatch=>({
    snapshot:{...snapshot,chunks:[],...(reason?{reason}:{diffMessage:message})},left:new Map(),right:new Map(),removed:new Map()
  });
  if(!patch||reason){
    const same=file.additions===0&&file.deletions===0;
    return unavailable(same&&file.status==='RENAMED'?'File renamed':same&&file.status==='COPIED'?'File copied':undefined);
  }
  const left=new Map<number,PatchLine>(),right=new Map<number,PatchLine>();
  const source=rows(text), offsets=[0];
  for(const row of source)offsets.push(offsets[offsets.length-1]+row.length);
  const lines=patch.split('\n');
  if(lines.at(-1)==='')lines.pop();
  let i=0,hunk=0,lastEnd=1,delta=0,added=0,removed=0;
  while(i<lines.length){
    const header=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i++]);
    if(!header)return unavailable();
    const oldCount=Number(header[2]??1),newCount=Number(header[4]??1);
    let old=Number(header[1])+(oldCount===0?1:0),next=Number(header[3])+(newCount===0?1:0);
    if(old<1||next<lastEnd||old-next!==removed-added)return unavailable();
    const oldEnd=old+oldCount,newEnd=next+newCount;
    if(newEnd>(deleted?1:source.length+1)||deleted&&oldEnd>source.length+1)return unavailable();
    hunk++;
    while(i<lines.length&&!lines[i].startsWith('@@ ')){
      if(lines[i].startsWith(' ')){
        const context=lines[i++].slice(1);
        if(deleted||next>=newEnd||old>=oldEnd||withoutEnd(source[next-1])!==withoutEnd(context))return unavailable();
        right.set(next,{side:'RIGHT',line:next,hunk,displayLine:next});
        old++;next++;
        if(lines[i]?.startsWith('\\ '))i++;
        continue;
      }
      const first=next,previous=old,id='gh-'+hunk+'-'+previous+'-'+first;
      const before:string[]=[];
      while(i<lines.length&&/^[+-]/.test(lines[i])){
        const row=lines[i++],raw=row.slice(1);
        const noEnd=lines[i]?.startsWith('\\ ');
        if(noEnd)i++;
        if(row[0]==='-'){
          if(old>=oldEnd)return unavailable();
          if(deleted&&withoutEnd(source[old-1])!==withoutEnd(raw))return unavailable();
          left.set(old,{side:'LEFT',line:old,hunk,chunkId:id,displayLine:deleted?old:first,
            ...(!deleted?{removedIndex:before.length}:{})});
          before.push(deleted?source[old-1]:raw+(noEnd?'':'\n'));
          old++;removed++;
        }else{
          if(deleted||next>=newEnd||withoutEnd(source[next-1])!==withoutEnd(raw))return unavailable();
          right.set(next,{side:'RIGHT',line:next,hunk,chunkId:id,displayLine:next});
          next++;added++;
        }
      }
      if(old===previous&&next===first)return unavailable();
      const start=offsets[first-1],end=offsets[next-1],oldText=before.join(''),newText=deleted?'':text.slice(start,end);
      const oldStart=start+delta;
      const chunk:Chunk={id,kind:oldText?(newText?'modify':'delete'):'add',line:deleted?previous:first,
        start,end,oldStart,oldEnd:oldStart+oldText.length,newText,oldText};
      if(deleted)chunk.fileChange='delete';
      else if(file.status==='ADDED')chunk.fileChange='add';
      snapshot.chunks.push(chunk);
      delta+=oldText.length-newText.length;
    }
    if(old!==oldEnd||next!==newEnd)return unavailable();
    lastEnd=next;
  }
  if((file.additions!==undefined&&file.additions!==added)||(file.deletions!==undefined&&file.deletions!==removed)
    ||deleted&&removed!==source.length||file.status==='ADDED'&&added!==source.length||!snapshot.chunks.length)return unavailable();
  const zones=new Map<string,PatchLine[]>();
  if(!deleted)for(const row of left.values()){
    const id=row.chunkId!;
    if(!zones.has(id))zones.set(id,[]);
    zones.get(id)!.push(row);
  }
  return {snapshot,left,right,removed:zones};
}
