import GitDiffBubble from './GitDiffBubble';
import GitChunkPreview,{ViewFileButton} from './GitChunkPreview';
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
    <header><span title={path}>{path}</span><ViewFileButton disabled={!preview || !!preview.reason}
      onClick={()=>{onClose();onOpenPreview(path);}}/></header>
    {actionError&&<p className="git-error" role="alert">{actionError}</p>}
    {readError ? <p className="git-error" role="alert">{readError}</p>
      : !preview ? <p className="git-empty">Loading diff…</p>
      : preview.reason ? <p className="git-empty">{preview.reason}</p>
      : preview.chunks.length ? <GitChunkPreview key={preview.version} path={path} preview={preview} busy={busy} onUnstage={unstage}/>
      : <p className="git-empty">{preview.patch?'No text changes':'No staged changes'}</p>}
  </GitDiffBubble>;
}
