import type {Chunk} from '../shared/types';
import {chunkCommand} from '../shared/gitStatus';
import './StagedChunks.css';

export default function StagedChunkActions({chunk,busy=false,onUnstage,onNavigate,canNavigate=false}:{
  chunk:Chunk;busy?:boolean;onUnstage?:(chunk:Chunk)=>void;
  onNavigate?:(direction:-1|1)=>void;canNavigate?:boolean;
}){
  return <div className={'review-actions staged-chunk-actions '+chunk.kind}>
    {onUnstage&&<button type="button" className="staged-unstage" title={chunkCommand}
      disabled={busy} onClick={()=>onUnstage(chunk)}>Unstage</button>}
    <span className={'review-state '+chunk.kind}>{chunk.kind[0].toUpperCase()+chunk.kind.slice(1)}</span>
    <span className="review-line">L{chunk.line}</span>
    {onNavigate&&<div className="staged-chunk-navigation">
      <button type="button" disabled={!canNavigate} onClick={()=>onNavigate(-1)}>Prev</button>
      <button type="button" disabled={!canNavigate} onClick={()=>onNavigate(1)}>Next</button>
    </div>}
  </div>;
}
