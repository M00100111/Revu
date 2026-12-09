import {useLayoutEffect,useRef,useState} from 'react';
import type {OpenFile} from './editor';
import GitDialog,{gitErrorText} from './GitDialog';
import {RowSwitch} from './GitPushDialog';
import './SaveAllDialog.css';

type Mode='save'|'discard';

export default function SaveAllDialog({files,onClose,onApply}:{
  files:OpenFile[]; onClose:()=>void; onApply:(mode:Mode,files:OpenFile[])=>Promise<void>;
}) {
  const [mode,setMode]=useState<Mode>('save');
  const [selected,setSelected]=useState(()=>new Set(files.map(file=>file.id)));
  const [confirming,setConfirming]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const running=useRef(false);
  const back=useRef<HTMLButtonElement>(null);
  const action=useRef<HTMLButtonElement>(null);
  const returning=useRef(false);
  useLayoutEffect(()=>{
    if (confirming) back.current?.focus();
    else if (returning.current) {action.current?.focus();returning.current=false;}
  },[confirming]);

  const targets=files.filter(file=>selected.has(file.id));
  const count=targets.length;
  const label=mode==='save'?'Save':'Discard';
  const note=count===0?'No files selected':
    (mode==='save'?'Save changes to ':'Discard unsaved changes to ')+count+(count===1?' file?':' files?');
  const groups=new Map<string,OpenFile[]>();
  for(const file of confirming?targets:files){
    const group=groups.get(file.project.id);
    if(group)group.push(file);else groups.set(file.project.id,[file]);
  }
  function toggle(id:string){
    setError('');
    setSelected(previous=>{
      const next=new Set(previous);
      if(next.has(id))next.delete(id);else next.add(id);
      return next;
    });
  }
  async function submit(){
    if(running.current||!count)return;
    setError('');
    if(mode==='discard'&&!confirming){setConfirming(true);return;}
    running.current=true;setBusy(true);
    try{await onApply(mode,targets);onClose();}
    catch(cause){setError(gitErrorText(cause));}
    finally{running.current=false;setBusy(false);}
  }
  return <GitDialog title={mode==='save'?'Save All':'Discard Changes'} note={note} size="form" busy={busy} onClose={onClose}>
    <div className="save-all-body" aria-busy={busy}>
      {confirming&&<p className="save-all-confirm">Discarding restores the selected files to their contents on disk. Their unsaved edits will be lost.</p>}
      {[...groups].map(([id,group])=><section key={id} className="save-all-project" aria-label={group[0].project.name}>
        <h3 title={group[0].project.root}>{group[0].project.name}</h3>
        <ul>{group.map(file=><li key={file.id}>
          <code title={file.path}>{file.path}</code>
          {!confirming&&<RowSwitch label={label} title={label+' '+file.path} ariaLabel={label+' '+file.project.name+'/'+file.path} on={selected.has(file.id)}
            disabled={busy} onClick={()=>toggle(file.id)}/>}
        </li>)}</ul>
      </section>)}
      {error&&<p className="git-error" role="alert">{error}</p>}
    </div>
    <footer>
      {confirming
        ?<button type="button" ref={back} className="save-all-back" disabled={busy}
          onClick={()=>{setError('');returning.current=true;setConfirming(false);}}>Back</button>
        :<div className="save-all-mode"><span>Mode</span>
          <div className="model-setting-switch" role="group" aria-label="Mode">
            {(['save','discard'] as const).map(value=><button type="button" key={value} disabled={busy}
              className={mode===value?'active':''} aria-pressed={mode===value}
              onClick={()=>{setMode(value);setError('');}}>{value==='save'?'Save':'Discard'}</button>)}
          </div>
        </div>}
      <button type="button" ref={action} className="agent-primary" disabled={busy||!count}
        onClick={()=>void submit()}>{label}</button>
    </footer>
  </GitDialog>;
}
