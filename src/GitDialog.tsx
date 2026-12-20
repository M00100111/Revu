import {useLayoutEffect, useRef, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';

export function gitErrorText(error:unknown) {
  return error instanceof Error ? error.message : String(error);
}

export default function GitDialog({title, note, noteTitle=note, noteHidden=false, headerAction, size='compact', children, onClose, busy=false}:{
  size?:'compact'|'form'|'wide'|'push'|'reset'|'merge'|'stash'|'worktree'|'upstream';
  title:string; note?:string; noteTitle?:string; noteHidden?:boolean; headerAction?:ReactNode; children:ReactNode; onClose:()=>void; busy?:boolean;
}) {
  const panelWindow=usePanelWindow();
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[panelWindow]);
  return createPortal(<dialog ref={ref} className="agent-modal git-dialog" data-size={size} data-app-scrollbars aria-label={title}
    onCancel={event=>{event.preventDefault(); if(!busy) onClose();}}>
    <header>{note
      ? <div className="git-dialog-caption"><strong>{title}</strong><span className="git-dialog-note" aria-hidden={noteHidden||undefined} title={noteTitle}>{note}</span></div>
      : <strong>{title}</strong>}
      {headerAction}
      <button className="icon-button" title="Close" aria-label="Close" disabled={busy} onClick={onClose}><Icon name="close" size={13}/></button>
    </header>
    {children}
  </dialog>,panelWindow.document.body);
}
