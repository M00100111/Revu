import GitDiffBubble from './GitDiffBubble';
import DiffPreview from './DiffPreview';
import StagedChunkActions from './StagedChunkActions';
import {useStagedChunks} from './useStagedChunks';

interface Props {
  projectId:string;
  path:string;
  anchor:HTMLElement;
  refreshKey:number;
  onClose:()=>void;
  onOpenPreview:(path:string)=>void;
}

export default function GitStatusPreview({projectId,path,anchor,refreshKey,onClose,onOpenPreview}:Props) {
  const {preview,readError,actionError,unstage,busy}=useStagedChunks(projectId,path,refreshKey);
  return <GitDiffBubble anchor={anchor} label="Staged diff" onClose={onClose}>
    <header><span title={path}>{path}</span><button type="button" disabled={!preview || !!preview.reason}
      onClick={()=>{onClose();onOpenPreview(path);}}>Open Preview</button></header>
    {actionError&&<p className="git-error" role="alert">{actionError}</p>}
    {readError ? <p className="git-error" role="alert">{readError}</p>
      : !preview ? <p className="git-empty">Loading diff…</p>
      : preview.reason ? <p className="git-empty">{preview.reason}</p>
      : preview.chunks.length ? <div className="staged-chunk-list" data-panel-scroll>
        {preview.chunks.map(chunk=><section key={chunk.id} data-staged-chunk={chunk.id}>
          <StagedChunkActions chunk={chunk} busy={busy} onUnstage={unstage}/>
          <DiffPreview oldText={chunk.oldText} newText={chunk.newText} highlightChanges={chunk.kind==='modify'}/>
        </section>)}
      </div>
      : preview.patch ? <pre className="git-staged-patch" data-panel-scroll>{preview.patch}</pre>
      : <p className="git-empty">No staged changes</p>}
  </GitDiffBubble>;
}
