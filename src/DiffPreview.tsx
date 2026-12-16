import { useMemo } from 'react';
import { inlineDiff, type InlineSegment } from '../shared/inlineDiff';

const content=(segments:InlineSegment[])=>segments.map((segment,index)=>segment.changed
  ? <mark key={index}>{segment.text}</mark>
  : <span key={index}>{segment.text}</span>);

export default function DiffPreview({oldText,newText,showBefore=true,showAfter=true,highlightChanges=true,wrap=false}:{
  oldText:string;newText:string;showBefore?:boolean;showAfter?:boolean;highlightChanges?:boolean;wrap?:boolean;
}){
  const parts=useMemo(()=>highlightChanges?inlineDiff(oldText,newText):undefined,[oldText,newText,highlightChanges]);
  return <div className={wrap?'diff-preview wrap':'diff-preview'}>
    {showBefore&&oldText&&<pre className="diff-before" aria-label="Before">
      {parts?content(parts.before):oldText}
    </pre>}
    {showAfter&&newText&&<pre className="diff-after" aria-label="After">
      {parts?content(parts.after):newText}
    </pre>}
  </div>;
}
