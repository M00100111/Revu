import {useEffect, useState, type ComponentProps} from 'react';
import ReadonlyEditor from './ReadonlyEditor';
import {errorMessage} from './files';
import {useGitRefresh} from './useGitRefresh';

export default function StagedFileEditor({projectId,path,...editor}:ComponentProps<typeof ReadonlyEditor>&{
  projectId:string;path:string;
}) {
  const {revision}=useGitRefresh(projectId);
  const [message,setMessage]=useState('Loading staged version…');
  useEffect(()=>{
    let active=true;
    void window.revu.git.stagedPreview(projectId,path).then(preview=>{
      if(!active||editor.model.isDisposed())return;
      setMessage(preview.reason??'');
      if(editor.model.getValue()!==preview.text)editor.model.setValue(preview.text);
    }).catch(error=>{if(active)setMessage(errorMessage(error));});
    return ()=>{active=false;};
  },[projectId,path,editor.model,revision]);
  return message?<p className="sidebar-empty" role="status">{message}</p>
    :<ReadonlyEditor {...editor} readOnlyMessage="The staged version is read-only."/>;
}
