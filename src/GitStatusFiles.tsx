import type {MouseEvent} from 'react';
import {statusCommandPreview, type GitStatus, type GitStatusAction, type GitStatusFile} from '../shared/gitStatus';
import {showContextMenu} from './ContextMenu';
import Icon from './Icon';

type FileOperation = 'stage' | 'unstage' | 'discard' | 'remove' | 'ignore';

interface FileListProps {
  status:GitStatus;
  staged:boolean;
  busy:boolean;
  blockStageAll?:boolean;
  selected:string|null;
  onAction:(action:GitStatusAction)=>void;
  onSelect:(file:GitStatusFile, anchor:HTMLElement)=>void;
  onReview?:(path:string)=>void;
}

export function defaultClear(status:GitStatus):Extract<GitStatusAction,{type:'clear'}> {
  return {type:'clear', unstaged:true, staged:!!status.head, untracked:true};
}

export default function GitStatusFiles({status,staged,busy,blockStageAll=false,selected,onAction,onSelect,onReview}:FileListProps) {
  const title=staged?'Staging Area':'Working Directory';
  const files=staged?status.staged:status.working;
  const verb=staged?'Unstage':'Stage';
  const all:GitStatusAction={type:staged?'unstageAll':'stageAll'};
  const clear=defaultClear(status);

  async function fileMenu(event:MouseEvent, file:GitStatusFile) {
    const operations:FileOperation[]=staged?['unstage']:['stage','discard','remove','ignore'];
    const choice=await showContextMenu(event,operations.map(type=>({
      id:type,
      label:type[0].toUpperCase()+type.slice(1),
      title:type==='ignore'?undefined:statusCommandPreview({type,file},status),
      disabled:busy || (type==='discard' && file.untracked) || (type==='ignore' && !file.untracked),
    })));
    if(choice)onAction({type:choice,file});
  }

  return <section className="git-status-group git-file-group" aria-label={title}>
    <header><h3>{title}</h3>
      {!staged && <button type="button" className="icon-button" aria-label="Clear" title={statusCommandPreview(clear,status)||'Clear'}
        disabled={busy || !status.staged.length && !status.working.length} onClick={()=>onAction(clear)}><Icon name="clear" size={16}/></button>}
      <button type="button" className="icon-button" aria-label={verb+' all files'} title={blockStageAll?'Save your conflict resolutions before staging.':statusCommandPreview(all,status)}
        disabled={busy || blockStageAll || (!files.length && (staged || !status.conflicts.length))} onClick={()=>onAction(all)}><Icon name={staged?'gitUnstageAll':'gitStageAll'} size={staged?14:16}/></button>
    </header>
    <div className="git-file-list" data-panel-scroll>{files.map(file=>{
      const action:GitStatusAction={type:staged?'unstage':'stage',file};
      return <div className={'git-status-row'+(selected===file.path?' selected':'')} key={file.path} onContextMenu={event=>void fileMenu(event,file)}>
        <button type="button" className="git-status-file" aria-label={file.path} title={file.path}
          onClick={event=>{if(event.detail<2)onSelect(file,event.currentTarget);}} onDoubleClick={()=>onReview?.(file.path)}>
          <span className="git-file-kind" data-kind={file.kind}>{file.kind}</span><span className="git-file-path">{file.path}</span>
        </button>
        <button type="button" className="icon-button" aria-label={verb+' '+file.path} title={statusCommandPreview(action,status)}
          disabled={busy} onClick={()=>onAction(action)}><Icon name={staged?'gitUnstage':'gitStage'} size={15}/></button>
      </div>;
    })}</div>
  </section>;
}
