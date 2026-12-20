import {useEffect, useState} from 'react';
import {formatGitCommand, gitConfigCommands, type GitRepositoryConfig} from '../shared/gitPage';
import GitDialog, {gitErrorText} from './GitDialog';

export default function GitRepositorySettings({projectId,onClose}:{projectId:string;onClose:()=>void}) {
  const [original,setOriginal]=useState<GitRepositoryConfig>();
  const [edited,setEdited]=useState<GitRepositoryConfig>();
  const [addition,setAddition]=useState<{name:string;url:string}|null>(null);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  useEffect(()=>{
    let active=true;
    void window.revu.git.getConfig(projectId).then(config=>{
      if(active){setOriginal(config);setEdited(config);}
    }).catch(error=>{if(active)setError(gitErrorText(error));});
    return ()=>{active=false;};
  },[projectId]);
  const name=addition?.name.trim(), url=addition?.url.trim();
  const config=edited && name && url ? {...edited,remotes:[...edited.remotes,{name,url}]} : edited;
  let preview='',validationError='';
  if(original && config) {
    try {preview=gitConfigCommands(original,config).map(formatGitCommand).join('\n');}
    catch(error){validationError=gitErrorText(error);}
  }
  const changed=addition!==null || !!preview || !!validationError;
  async function save() {
    if(!original || !config || !changed || saving) return;
    if(validationError){setError(validationError);return;}
    setSaving(true);setError('');
    try {
      await window.revu.git.saveConfig(projectId,original,config);
      onClose();
    } catch(error) {setError(gitErrorText(error));}
    finally {setSaving(false);}
  }
  return <GitDialog title="Settings" size="wide" onClose={onClose} busy={saving}>
    <div className="git-config-body">
      {!edited && !error && <p className="git-empty">Loading settings…</p>}
      {edited && original && <fieldset disabled={saving}>
        <div className="git-config-section"><strong>Remotes</strong>
          <button disabled={addition!==null} onClick={()=>setAddition({name:'',url:''})}>Add</button>
        </div>
        {edited.remotes.map(remote=><div className="git-remote-row" key={remote.name}>
          <code>git remote set-url -- <bdi>{remote.name}</bdi></code>
          <span className="git-config-value" data-quoted={/\s/.test(remote.url)}>
            <input aria-label={remote.name+' URL'} value={remote.url} spellCheck={false}
              className={remote.url!==original.remotes.find(item=>item.name===remote.name)?.url?'changed':''}
              onChange={event=>setEdited({...edited,remotes:edited.remotes.map(item=>item.name===remote.name?{...item,url:event.target.value}:item)})}/>
          </span>
          <button title={formatGitCommand(['remote','remove','--',remote.name])} onClick={()=>setEdited({...edited,remotes:edited.remotes.filter(item=>item.name!==remote.name)})}>Delete</button>
        </div>)}
        {addition && <div className="git-remote-row git-new-remote"><code>git remote add --</code>
          <input autoFocus className="changed" placeholder="Name" aria-label="New remote name" value={addition.name} spellCheck={false}
            onChange={event=>setAddition({...addition,name:event.target.value})}/>
          <span className="git-config-value" data-quoted={/\s/.test(addition.url.trim())}>
            <input className="changed" placeholder="URL" aria-label="New remote URL" value={addition.url} spellCheck={false}
              onChange={event=>setAddition({...addition,url:event.target.value})}/>
          </span>
        </div>}
        <div className="git-identities">{(['userName','email'] as const).map(field=><label className="git-identity-row" key={field}>
          <strong>{field==='userName'?'User name':'Email'}</strong>
          <code>git config --local {field==='userName'?'user.name':'user.email'}</code>
          <span className="git-config-value" data-quoted={field==='userName'}>
            <input value={edited[field]} spellCheck={false} className={edited[field]!==original[field]?'changed':''}
              aria-label={field==='userName'?'User name':'Email'} onChange={event=>setEdited({...edited,[field]:event.target.value})}/>
          </span>
        </label>)}</div>
      </fieldset>}
      {error && <p className="git-error" role="alert">{error}</p>}
    </div>
    <footer><button className="agent-primary git-save" title={preview || undefined} disabled={!changed || saving} onClick={()=>void save()}>{saving?'Saving':'Save'}</button></footer>
  </GitDialog>;
}
