import {statusCommandPreview,type GitStatus,type GitStatusAction} from '../shared/gitStatus';
import GitDialog from './GitDialog';

type Clear = Extract<GitStatusAction, {type:'clear'}>;
export type StatusConfirmation = Clear | {type:'discard'|'remove',file:GitStatus['working'][number]};

interface ConfirmationProps {
  status:GitStatus;
  action:StatusConfirmation;
  busy:boolean;
  error:string;
  onChange:(action:StatusConfirmation)=>void;
  onClose:()=>void;
  onExecute:(action:StatusConfirmation)=>void;
}

export default function GitStatusDialog({status,action,busy,error,onChange,onClose,onExecute}:ConfirmationProps) {
  const title=action.type==='clear'?'Clear':action.type==='remove'?'Remove':'Discard';
  const current:StatusConfirmation=action.type==='clear' && !status.head && action.staged ? {...action,staged:false} : action;
  const preview=statusCommandPreview(current,status);
  const stale=current.type!=='clear' && !status.working.some(file=>file.path===current.file.path && file.untracked===current.file.untracked);
  return <GitDialog title={title} onClose={onClose} busy={busy}>
    <div className="git-status-confirm">
      {current.type==='clear' && <fieldset disabled={busy}>
        <label><input type="checkbox" checked={current.unstaged}
          onChange={event=>onChange({...current,unstaged:event.target.checked, staged:event.target.checked && current.staged})}/>Clear Unstaged Changes</label>
        <label title={status.head?undefined:'Requires an initial commit.'}><input type="checkbox" checked={current.staged} disabled={!status.head}
          onChange={event=>onChange({...current,staged:event.target.checked,unstaged:event.target.checked || current.unstaged})}/>Clear Staged Changes</label>
        <label><input type="checkbox" checked={current.untracked}
          onChange={event=>onChange({...current,untracked:event.target.checked})}/>Clear Untracked Files</label>
      </fieldset>}
      <pre className="git-action-preview" aria-label="Command preview">{preview}</pre>
      {(error || stale) && <p className="git-error" role="alert">{error || 'This file changed. Select it again in Status.'}</p>}
    </div>
    <footer><button type="button" className="agent-primary" disabled={!preview || stale || busy} title={preview}
      onClick={()=>onExecute(current)}>Execute</button></footer>
  </GitDialog>;
}
