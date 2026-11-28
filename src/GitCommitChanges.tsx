import {useEffect,useRef,useState} from 'react';
import type {GitCommitChanges as Changes,GitCommitFilePreview} from '../shared/gitCommitPreview';
import DiffPreview from './DiffPreview';
import {gitErrorText} from './GitDialog';
import GitChunkActions from './StagedChunkActions';
import './GitCommitChanges.css';

interface Props {
  projectId:string;
  sha:string;
  onOpenPreview:(file:GitCommitFilePreview)=>void;
}

function FileChanges({projectId,sha,parentNumber,path,onOpenPreview}:Props&{parentNumber:number;path:string}){
  const [file,setFile]=useState<GitCommitFilePreview|null>(null);
  const [error,setError]=useState('');
  const list=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    let active=true;
    void window.revu.git.commitFilePreview(projectId,sha,parentNumber,path).then(snapshot=>{
      if(active)setFile(snapshot);
    }).catch(reason=>{if(active)setError(gitErrorText(reason));});
    return ()=>{active=false;};
  },[projectId,sha,parentNumber,path]);
  function navigate(index:number,direction:-1|1){
    const rows=list.current?.querySelectorAll<HTMLElement>('section[data-commit-chunk]');
    if(!rows?.length)return;
    const target=rows[(index+direction+rows.length)%rows.length];
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  return <section className="git-commit-file-diff" aria-label="Commit file diff">
    <header><span title={path}>{path}</span>
      <button type="button" disabled={!file||!!file.reason} onClick={()=>file&&onOpenPreview(file)}>Open Preview</button>
    </header>
    {error?<p className="git-error" role="alert">{error}</p>:!file?<p className="git-empty">Loading diff…</p>:
    file.diffMessage?<p className="git-empty">{file.diffMessage}</p>:
      <div className="staged-chunk-list" ref={list} data-panel-scroll>
        {file.chunks.map((chunk,index)=><section key={chunk.id} data-commit-chunk={chunk.id} tabIndex={-1}>
          <GitChunkActions chunk={chunk} canNavigate={file.chunks.length>1} onNavigate={direction=>navigate(index,direction)}/>
          <DiffPreview oldText={chunk.oldText} newText={chunk.newText} highlightChanges={chunk.kind==='modify'}/>
        </section>)}
      </div>}
  </section>;
}

export default function GitCommitChanges({projectId,sha,onOpenPreview}:Props){
  const [parent,setParent]=useState(1);
  const [changes,setChanges]=useState<Changes|null>(null);
  const [selectedPath,setSelectedPath]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    setError('');
    void window.revu.git.commitChanges(projectId,sha,parent).then(result=>{
      if(!active)return;
      setSelectedPath(path=>result.files.some(row=>row.path===path)?path:(result.files[0]?.path??''));
      setChanges(result);
    }).catch(reason=>{if(active)setError(gitErrorText(reason));});
    return ()=>{active=false;};
  },[projectId,sha,parent]);
  return <section className="git-commit-changes" aria-label="Commit Changes">
    <header><h3>Commit Changes</h3>
      {changes&&changes.parents.length>1&&<div className="model-setting-switch" role="group" aria-label="Comparison parent">
        {changes.parents.map((item,index)=><button type="button" key={index}
          className={parent===index+1?'active':''} aria-pressed={parent===index+1}
          title={item.shortSha+' '+item.subject} onClick={()=>setParent(index+1)}>Parent {index+1}</button>)}
      </div>}
    </header>
    {error?<p className="git-error" role="alert">{error}</p>:
      !changes||changes.parentNumber!==parent?<p className="git-empty">Loading changes…</p>:
      !changes.files.length?<p className="git-empty">No file changes</p>:
      <div className="git-commit-changes-panes">
        <div className="git-commit-files" aria-label="Changed files" data-panel-scroll>
          {changes.files.map(row=><button type="button" className="git-status-file" key={row.path} title={row.path}
            aria-pressed={row.path===selectedPath} onClick={()=>setSelectedPath(row.path)}>
            <span className="git-file-kind" data-kind={row.kind}>{row.kind}</span><span className="git-file-path">{row.path}</span>
          </button>)}
        </div>
        {selectedPath&&<FileChanges key={JSON.stringify([sha,parent,selectedPath])} projectId={projectId} sha={sha}
          parentNumber={parent} path={selectedPath} onOpenPreview={onOpenPreview}/>}
      </div>}
  </section>;
}
