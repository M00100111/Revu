import {Fragment,useEffect,useMemo,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import type {Chunk} from '../shared/types';
import {inlineDiff,type InlineSegment} from '../shared/inlineDiff';
import type {GitFileSnapshot} from '../shared/gitCommitPreview';
import {monaco,tokenizeSnapshot} from './editor';
import Icon from './Icon';
import StagedChunkActions from './StagedChunkActions';
import {previewContextRanges,type ContextRange} from './gitPreviewContext';

export function ViewFileButton({disabled,onClick}:{disabled:boolean;onClick:()=>void}){
  return <button type="button" className="icon-button" title="View File" aria-label="View File"
    disabled={disabled} onClick={onClick}><Icon name="viewFile" size={16}/></button>;
}

type Snapshot=Pick<GitFileSnapshot,'text'|'chunks'|'deleted'>;
type Span={start:number;end:number};
type Token={offset:number;type:string};
const lines=(text:string)=>text.match(/[^\n]*\n|[^\n]+$/g)??[];
const contextStep=3;

// Convert changed character runs to columns, retaining Git's original line endings.
function lineHighlights(segments:InlineSegment[]){
  const result:Span[][]=[[]];
  let column=0;
  for(const segment of segments){
    const pieces=segment.text.split('\n');
    pieces.forEach((piece,i)=>{
      if(i){result.push([]);column=0;}
      if(segment.changed&&piece.length)result[result.length-1].push({start:column,end:column+piece.length});
      column+=piece.length;
    });
  }
  return result;
}

function CodeLine({number,raw,kind,tokens,marks=[]}:{number:number;raw:string;kind:'context'|'before'|'after'|'outside-patch';tokens?:Token[];marks?:Span[]}){
  const text=raw.replace(/\r?\n$/,'');
  const stops=new Set([0,text.length]);
  for(const token of tokens??[])if(token.offset<text.length)stops.add(token.offset);
  for(const mark of marks){stops.add(Math.min(mark.start,text.length));stops.add(Math.min(mark.end,text.length));}
  const points=[...stops].sort((a,b)=>a-b);
  let tokenIndex=0,markIndex=0;
  return <div className={'git-code-line '+kind}><span className="git-code-number">{number}</span><code>
    {points.slice(0,-1).map((pos,i)=>{
      while(tokens&&tokenIndex+1<tokens.length&&tokens[tokenIndex+1].offset<=pos)tokenIndex++;
      while(markIndex<marks.length&&marks[markIndex].end<=pos)markIndex++;
      return <span key={pos} data-token={tokens?.[tokenIndex]?.type.split('.')[0]}
        className={marks[markIndex]?.start<=pos?'git-code-mark':undefined}>{text.slice(pos,points[i+1])}</span>;
    })}</code></div>;
}

function ContextLines({source,tokens,range,previous,next}:{
  source:string[];tokens?:Token[][];range:ContextRange;previous:boolean;next:boolean;
}){
  const {start,end,kind}=range;
  const [count,setCount]=useState(kind==='local'?contextStep:0);
  const rows=(from:number,to:number)=>source.slice(from,to).map((raw,i)=>
    <CodeLine key={from+i} number={from+i+1} raw={raw} kind={kind==='outside'?'outside-patch':'context'} tokens={tokens?.[from+i]}/>);
  if(kind==='patch')return rows(start,end);
  const prefixEnd=previous?Math.min(start+count,end):start;
  const suffixStart=next?Math.max(end-count,prefixEnd):end;
  const hidden=suffixStart-prefixEnd;
  const reveal=Math.min(hidden,previous&&next?2*contextStep:contextStep);
  const label=`Show ${reveal} more context ${reveal===1?'line':'lines'} (${hidden} hidden)`;
  function expand(button:HTMLButtonElement){
    const list=button.parentElement!;
    // At the start, pin the first existing code line as earlier lines appear above
    // it. Inside the file, keep the button in place while it can still expand.
    const anchor=!previous?button.nextElementSibling:reveal<hidden?button:button.previousElementSibling;
    const relativeTop=()=>anchor?anchor.getBoundingClientRect().top-list.getBoundingClientRect().top:0;
    const top=relativeTop();
    flushSync(()=>setCount(current=>current+contextStep));
    if(anchor&&list.contains(anchor))list.scrollTop+=relativeTop()-top;
  }
  return <>{rows(start,prefixEnd)}
    {hidden>0&&<button type="button" className="git-code-gap" title={label} aria-label={label}
      onClick={event=>expand(event.currentTarget)}>⋯</button>}
    {rows(suffixStart,end)}</>;
}

function previewLines({text,chunks,deleted}:Snapshot,patchLines?:ReadonlyMap<number,unknown>){
  const after=deleted?'':text;
  const source=lines(after);
  let offset=0,oldDelta=0;
  const oldParts:string[]=[];
  const blocks=chunks.map(chunk=>{
    oldParts.push(after.slice(offset,chunk.start),chunk.oldText);
    offset=chunk.end;
    const start=chunk.line-1;
    const beforeLines=lines(chunk.oldText),afterLines=lines(chunk.newText);
    const oldStart=start+oldDelta;
    oldDelta+=beforeLines.length-afterLines.length;
    const marked=chunk.kind==='modify'?inlineDiff(chunk.oldText,chunk.newText):undefined;
    return {chunk,start,oldStart,end:start+afterLines.length,beforeLines,afterLines,
      beforeMarks:marked?lineHighlights(marked.before):[],afterMarks:marked?lineHighlights(marked.after):[]};
  });
  oldParts.push(after.slice(offset));
  const context=blocks.map(({start},i)=>previewContextRanges(blocks[i-1]?.end??0,start,patchLines));
  if(blocks.length)context.push(previewContextRanges(blocks[blocks.length-1].end,source.length,patchLines));
  return {after,before:oldParts.join(''),source,blocks,context};
}

export default function GitChunkPreview({preview,path,busy,onUnstage,patchLines}:{
  preview:Snapshot;path:string;busy?:boolean;onUnstage?:(chunk:Chunk)=>void;patchLines?:ReadonlyMap<number,unknown>;
}){
  const list=useRef<HTMLDivElement>(null);
  const data=useMemo(()=>previewLines(preview,patchLines),[preview,patchLines]);
  const [syntax,setSyntax]=useState<{source:typeof data;before:Token[][];after:Token[][]}>();
  useEffect(()=>{
    let live=true;
    const name=path.split('/').at(-1)!.toLowerCase();
    const language=monaco.languages.getLanguages().find(lang=>lang.filenames?.some(f=>f.toLowerCase()===name)
      ||lang.extensions?.some(ext=>name.endsWith(ext.toLowerCase())))?.id;
    if(language)void Promise.all([tokenizeSnapshot(data.before,language),tokenizeSnapshot(data.after,language)])
      .then(([before,after])=>{if(live)setSyntax({source:data,before,after});}).catch(()=>{});
    return ()=>{live=false;};
  },[path,data]);
  const tokens=syntax?.source===data?syntax:undefined;
  function context(index:number){
    return data.context[index]?.map(range=><ContextLines key={range.start} range={range} source={data.source}
      tokens={tokens?.after} previous={index>0||range.start>0} next={index<data.blocks.length||range.end<data.source.length}/>);
  }
  function navigate(index:number,direction:number){
    const rows=list.current?.querySelectorAll<HTMLElement>('section.inline-review');
    if(!rows?.length)return;
    const target=rows[(index+direction+rows.length)%rows.length];
    target.focus({preventScroll:true});target.scrollIntoView({block:'start',inline:'nearest'});
  }
  return <div className="staged-chunk-list git-code-preview" ref={list} data-panel-scroll>{data.blocks.map((block,i)=>{
    const {chunk,start,oldStart}=block;
    return <Fragment key={chunk.id}>
      {context(i)}
      <section className="inline-review" tabIndex={-1} data-staged-chunk={onUnstage?chunk.id:undefined} data-commit-chunk={onUnstage?undefined:chunk.id}>
        <StagedChunkActions chunk={chunk} busy={busy} onUnstage={onUnstage} canNavigate={data.blocks.length>1}
          onNavigate={direction=>navigate(i,direction)}/>
        {block.beforeLines.map((raw,j)=><CodeLine key={j} raw={raw} kind="before" number={oldStart+j+1}
          tokens={tokens?.before[oldStart+j]} marks={block.beforeMarks[j]}/>)}
        {block.afterLines.map((raw,j)=><CodeLine key={j} raw={raw} kind="after" number={start+j+1}
          tokens={tokens?.after[start+j]} marks={block.afterMarks[j]}/>)}
      </section>
    </Fragment>;
  })}{context(data.blocks.length)}</div>;
}
