import {useEffect, useState} from 'react';
import type {GitHubAuthAction, GitHubAuthState} from '../shared/githubAuth';
import GitDialog from './GitDialog';
import GitHubRepositoryPanel, {type GitHubProjectProps} from './GitHubRepositoryPanel';
import {GitHubChunkSlot} from './GitHubChunks';
import {clearPullSessions} from './githubPullSession';
import Icon from './Icon';
import {PanelPortal} from './PanelPortal';
import ResizeHandle from './ResizeHandle';
import ScrollbarScope from './ScrollbarScope';
import './GitHubPage.css';

interface GitHubPageProps extends GitHubProjectProps {
  width: number;
  onResize: (width: number) => void;
  detachedWindow: Window | null;
  onToggleWindow: () => void;
}

function GitHubAccountSettings({account, onSignOut, notice}: {
  account: Extract<GitHubAuthState, {status: 'connected'}>;
  onSignOut: () => void;
  notice: string;
}) {
  const [open, setOpen] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const {login, name, avatarUrl} = account;
  return <>
    <span className="github-login" title={login}>{login}</span>
    <button className="icon-button" title="GitHub Settings" aria-label="GitHub Settings"
      aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon name="sessionSettings" size={17}/>
    </button>
    {open && <GitDialog title="GitHub Settings" onClose={() => setOpen(false)}>
      <div className="github-profile">
        {avatarUrl && !avatarFailed
          ? <img src={avatarUrl} width={40} height={40} alt="" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)}/>
          : <Icon name="github" size={40}/>}
        <div className="github-identity">
          {name && <strong title={name}>{name}</strong>}
          <span title={'@' + login}>@{login}</span>
        </div>
        <button className="github-sign-out" onClick={onSignOut}>Sign out</button>
      </div>
      {notice && <p className="git-error" role="alert">{notice}</p>}
    </GitDialog>}
  </>;
}

export default function GitHubPage({width, onResize, detachedWindow, onToggleWindow, ...projectProps}: GitHubPageProps) {
  const [state, setState] = useState<GitHubAuthState>({status: 'checking'});
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState<{code: string} | null>(null);

  useEffect(() => {
    if (state.status === 'signedOut') clearPullSessions();
  }, [state.status]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    let initial = true;
    const unsubscribe = window.revu.github.onChange(next => {
      initial = false;
      setNotice('');
      setCopied(null);
      setState(next);
    });
    void window.revu.github.run('status').then(current => {
      if (initial) setState(current);
    }).catch(() => {
      if (initial) setState({status: 'unavailable', message: 'Could not check your GitHub connection.'});
    });
    return () => {
      initial = false;
      unsubscribe();
    };
  }, []);

  async function run(action: GitHubAuthAction) {
    setNotice('');
    try {
      const current = await window.revu.github.run(action);
      if (action === 'copyCode' && current.status === 'waiting') setCopied({code: current.code});
    } catch {
      if (action === 'copyCode') setCopied(null);
      setNotice(action === 'openBrowser' ? 'Open github.com/login/device in your browser.' : 'Action failed. Please try again.');
    }
  }

  return <PanelPortal targetWindow={detachedWindow}><ScrollbarScope><GitHubChunkSlot>
    <aside className="explorer github-page" aria-label="GitHub" style={{width: detachedWindow ? '100%' : width}}>
      <header className="explorer-header">
        <span>GitHub</span>
        <div className="review-header-actions">
          {state.status === 'connected' &&
            <GitHubAccountSettings account={state} onSignOut={() => run('signOut')} notice={notice}/>}
          {!detachedWindow && <button className="icon-button" title="Separate GitHub window" aria-label="Separate GitHub window" onClick={onToggleWindow}>
            <Icon name="panelSeparate" size={17}/>
          </button>}
        </div>
      </header>
      {state.status === 'connected' ? <GitHubRepositoryPanel {...projectProps} login={state.login}/> : <div className="github-account" aria-live="polite">
        <Icon name="github" size={64}/>
        {state.status === 'signedOut' && <>
          {state.message && <p role="alert">{state.message}</p>}
          <button className="agent-primary" onClick={() => run('connect')}>Connect to GitHub</button>
        </>}
        {state.status === 'checking' && <p>Checking connection…</p>}
        {state.status === 'connecting' && <p>Connecting…</p>}
        {state.status === 'waiting' && <>
          <p>{state.message ?? 'Paste this code on GitHub to authorize'}</p>
          <button className="github-code" title="Copy code" aria-label={'Copy code ' + state.code} onClick={() => run('copyCode')}>
            {state.code}<Icon name={copied?.code === state.code ? 'check' : 'commonCopy'} size={15}/>
          </button>
        </>}
        {(state.status === 'connecting' || state.status === 'waiting') &&
          <div className="github-approval">
            {state.status === 'waiting' && <p>Waiting for approval…</p>}
            <button className="github-secondary" onClick={() => run('cancel')}>Cancel</button>
          </div>}
        {state.status === 'waiting' &&
          <button className="agent-primary" onClick={() => run('openBrowser')}>Open GitHub</button>}
        {state.status === 'unavailable' && <>
          <p role="alert">{state.message}</p>
          <button className="agent-primary" onClick={() => run('retry')}>Retry</button>
          <button className="github-secondary" onClick={() => run('signOut')}>Sign out</button>
        </>}
        {notice && <p>{notice}</p>}
      </div>}
      {!detachedWindow && <ResizeHandle onResize={onResize}/>}
    </aside>
  </GitHubChunkSlot></ScrollbarScope></PanelPortal>;
}
