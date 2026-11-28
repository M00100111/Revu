import {Fragment,useEffect,useMemo,useState} from 'react';
import {lastSelectedLine,type SelectionSnapshot,type CitationSnapshot} from '../shared/citations';

interface Token {offset:number;type:string}
export type SnapshotTokenizer=(text:string,language:string)=>Promise<Token[][]>;

export function snapshotLines(snapshot:SelectionSnapshot){
  const parts=snapshot.text.split(/(\r\n|\r|\n)/),lines:{text:string;eol:string}[]=[];
  for(let index=0;index<parts.length;index+=2){
    if(index>0&&index===parts.length-1&&!parts[index])break;
    lines.push({text:parts[index],eol:parts[index+1]??''});
  }
  let indent:string|undefined;
  if(snapshot.wholeLines??(snapshot.startColumn===1&&snapshot.endColumn===1&&snapshot.endLine>snapshot.startLine)){
    for(const line of lines){
      if(!line.text.trim())continue;
      const prefix=/^[\t ]*/.exec(line.text)![0];
      if(indent===undefined)indent=prefix;
      else{let count=0;while(count<indent.length&&indent[count]===prefix[count])count++;indent=indent.slice(0,count);}
      if(!indent)break;
    }
  }
  return {lines,indent:indent??''};
}

function SelectionCode({snapshot,tokenize}:{snapshot:SelectionSnapshot;tokenize?:SnapshotTokenizer}){
  const {lines,indent}=useMemo(()=>snapshotLines(snapshot),[snapshot]);
  const [syntax,setSyntax]=useState<{source:SelectionSnapshot;lines:Token[][]}>();
  useEffect(()=>{
    let active=true;
    if(tokenize)void tokenize(snapshot.text,snapshot.language).then(lines=>{if(active)setSyntax({source:snapshot,lines});}).catch(()=>{});
    return ()=>{active=false;};
  },[snapshot,tokenize]);
  const last=lastSelectedLine(snapshot);
  return <><header className="citation-caption" title={snapshot.path}>{snapshot.path.split(/[\\/]/).at(-1)} · {snapshot.startLine}{last!==snapshot.startLine?'–'+last:''}</header>
    <div className="citation-listing"><div className="citation-line-numbers" aria-hidden="true">
      {lines.map((_,index)=><span key={index} data-line={snapshot.startLine+index}/>)}
    </div><pre><code>{lines.map(({text,eol},index)=>{
      const hidden=indent&&text.startsWith(indent)?indent:'';
      const tokens=syntax?.source===snapshot?syntax.lines[index]:undefined;
      return <Fragment key={index}>{hidden&&<span className="citation-indent">{hidden}</span>}{tokens?.length?tokens.map((token,position)=>{
        const end=tokens[position+1]?.offset??text.length;if(end<=hidden.length)return null;
        return <span key={position} data-token={token.type.split('.')[0]}>{text.slice(Math.max(token.offset,hidden.length),end)}</span>;
      }):text.slice(hidden.length)}{eol}</Fragment>;
    })}</code></pre></div></>;
}

export function CitationCode({snapshot,tokenize}:{snapshot:CitationSnapshot;tokenize?:SnapshotTokenizer}){
  if(snapshot.customType!=='cite_conflict'&&snapshot.customType!=='cite_diff')
    return <SelectionCode snapshot={snapshot} tokenize={tokenize}/>;
  if(snapshot.customType==='cite_diff')return <div className="citation-git-preview">
    <header><strong>{snapshot.path}</strong><span>{snapshot.reviewState[0].toUpperCase()+snapshot.reviewState.slice(1)}</span></header>
    {(['before','after'] as const).map(side=><section key={side} data-side={side}>
      <h4>{side==='before'?'Before':'After'}</h4><pre><code>{snapshot[side].text}</code></pre>
    </section>)}
  </div>;
  return <div className="citation-git-preview">
    <header><strong>Conflict</strong><span>{snapshot.path}</span></header>
    {(['current','base','incoming'] as const).map(side=>{
      const part=snapshot[side];if(!part)return null;
      return <section key={side} data-side={side}><h4>{side[0].toUpperCase()+side.slice(1)}{part.label&&<small>{part.label}</small>}</h4>
        <pre><code>{part.text}</code></pre></section>;
    })}
    {snapshot.choice&&<section data-side="result"><h4>Result<small>{snapshot.choice[0].toUpperCase()+snapshot.choice.slice(1)}</small></h4>
      <pre><code>{snapshot.result}</code></pre></section>}
  </div>;
}
