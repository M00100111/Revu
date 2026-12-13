import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Project} from '../shared/types';
import {selectGitHubRemote, type GitHubFile, type GitHubRemote, type GitHubRepositoryResult} from '../shared/github';
import GitHubCodeView from './GitHubCodeView';
import GitHubPullRequestsView from './GitHubPullRequestsView';
import GitHubPullDetail from './GitHubPullDetail';
import type {PullRequestItem} from '../shared/githubPullRequests';
import {pullSession, recentPull, rememberPull} from './githubPullSession';
import {usePanelWindow} from './PanelPortal';
import GitRepositorySettings from './GitRepositorySettings';
import ProjectDropdown from './ProjectDropdown';
import Icon from './Icon';

export interface GitHubProjectProps {
  projects: Project[];
  project?: Project;
  onProjectChange: (root: string) => void;
  onOpenGit: (id: string) => void;
  onGitHubFile: (project: Project, file: GitHubFile, keep: boolean) => void;
}

type View = 'Code' | 'Pull requests' | 'Detail';
type PanelProps = GitHubProjectProps & {login: string};

export default function GitHubRepositoryPanel({project, ...props}: PanelProps) {
  const [view, setView] = useState<View>('Code');
  if (!project) return <p className="sidebar-empty">Open a project to begin</p>;
  return <Repository key={JSON.stringify([props.login, project.id])} {...props} project={project} view={view} setView={setView}/>;
}

function Repository({projects, project, onProjectChange, onOpenGit, onGitHubFile, login, view: requestedView, setView}:
  PanelProps & {project: Project; view: View; setView: (view: View) => void}) {
  const storageKey = 'revu-github-remote:' + project.root;
  const [preferred, setPreferred] = useState(() => localStorage.getItem(storageKey));
  const [remotes, setRemotes] = useState<GitHubRemote[] | null>();
  const [result, setResult] = useState<GitHubRepositoryResult>();
  const [revision, setRevision] = useState(0);
  const [settings, setSettings] = useState(false);
  const [openCounts, setOpenCounts] = useState<Record<number, number>>({});
  const [localError, setLocalError] = useState(false);
  const [accessError, setAccessError] = useState(false);
  const remote = remotes && selectGitHubRemote(remotes, preferred);
  const repository = result?.status === 'ready' ? result.repository : null;
  const repositoryId = repository?.id;
  const scope = JSON.stringify([login, project.root, remote?.fullName ?? preferred]);
  const [tab, setTab] = useState(() => ({scope, item: recentPull(scope)}));
  const selected = tab.scope === scope ? tab.item : undefined;
  const [snapshotSha, setSnapshotSha] = useState<string>();
  const view = requestedView === 'Detail' && !selected ? 'Pull requests' : requestedView;
  const beforeDetailClick = useRef<View>(view);
  const toolbar = useRef<HTMLDivElement>(null);
  const panel = usePanelWindow();
  const updatePull = useCallback((item: PullRequestItem) => setTab({scope, item}), [scope]);
  useEffect(() => {
    if (tab.scope !== scope) {
      setTab({scope, item: undefined});
      setSnapshotSha(undefined);
    }
    rememberPull(scope, selected);
  }, [scope, selected, tab.scope]);

  // Measure the actual title, project and count instead of assuming a character width.
  useLayoutEffect(() => {
    const bar = toolbar.current;
    if (!bar || !selected || !repository) return;
    const buttons = bar.querySelector<HTMLElement>('.github-views')!;
    function fit() {
      const limit = bar!.getBoundingClientRect().right - 8;
      bar!.dataset.fit = 'full';
      for (const mode of ['detail', 'hide-visibility', 'compact']) {
        if (buttons.getBoundingClientRect().right <= limit + 0.5) break;
        bar!.dataset.fit = mode;
      }
    }
    fit();
    const observer = new panel.ResizeObserver(fit);
    observer.observe(bar);
    return () => { observer.disconnect(); delete bar.dataset.fit; };
  }, [panel, selected, project.name, repository, openCounts]);
  const onOpenCount = useCallback((count: number) => {
    if (repositoryId !== undefined) setOpenCounts(current => ({...current, [repositoryId]: count}));
  }, [repositoryId]);

  function reload() {
    setAccessError(false);
    setLocalError(false);
    setRemotes(undefined);
    setResult(undefined);
    setRevision(value => value + 1);
  }

  useEffect(() => window.revu.github.onConfigChanged(id => {
    if (id === project.id) reload();
  }), [project.id]);

  useEffect(() => {
    let active = true;
    void window.revu.github.remotes(project.id).then(list => {
      if (!active) return;
      setRemotes(list);
      if (!list?.length) {
        localStorage.removeItem(storageKey);
        setPreferred(null);
      }
    }).catch(() => {
      if (active) setLocalError(true);
    });
    return () => { active = false; };
  }, [project.id, storageKey, revision]);

  useEffect(() => {
    if (!remote) return;
    let active = true;
    localStorage.setItem(storageKey, remote.fullName);
    setPreferred(remote.fullName);
    void window.revu.github.repository(remote.fullName).then(response => {
      if (active) setResult(response);
    }).catch(() => {
      if (active) setResult({status: 'offline'});
    });
    return () => { active = false; };
  }, [remote, storageKey]);

  function chooseRemote(fullName: string) {
    if (remote?.fullName === fullName) return;
    setResult(undefined);
    setAccessError(false);
    setPreferred(fullName);
  }

  function manageAccess() {
    setAccessError(false);
    void window.revu.github.manageAccess(repository?.fullName ?? remote?.fullName).catch(() => setAccessError(true));
  }

  function content() {
    if (localError) return <>
      <p>Unable to read Git configuration</p>
      <button className="agent-primary" onClick={reload}>Retry</button>
    </>;
    if (remotes === null) return <>
      <p>No Git repository initialized</p>
      <button className="agent-primary" onClick={() => onOpenGit(project.id)}>Open Git</button>
    </>;
    if (remotes?.length === 0) return <>
      <p>No GitHub remote configured</p>
      <button className="agent-primary" onClick={() => setSettings(true)}>Git Settings</button>
    </>;
    if (result?.status === 'inaccessible') return <>
      <p>Unable to access repository</p>
      <button className="agent-primary" onClick={manageAccess}>Manage access</button>
      {accessError && <p role="alert">Could not open GitHub in your browser.</p>}
      <div className="github-approval">
        <button className="github-secondary" onClick={reload}>Retry</button>
        <button className="github-secondary" onClick={() => setSettings(true)}>Git Settings</button>
      </div>
    </>;
    if (result?.status === 'limited' || result?.status === 'offline') return <>
      <p>{result.status === 'limited' ? 'GitHub rate limit reached. Try again later.' : 'Unable to reach GitHub'}</p>
      <button className="agent-primary" onClick={reload}>Retry</button>
    </>;
    return <p>Loading repository…</p>;
  }

  const remoteMenu = remotes && remotes.length > 1 && remote && <div className="github-remote">
    <ProjectDropdown label="GitHub remote" allowAll={false} value={remote.fullName} onChange={chooseRemote}
      projects={remotes.map(item => ({id: item.fullName, name: item.name, description: item.fullName}))}/>
  </div>;

  function openUrl(url: string) {
    void window.revu.openExternal(url).then(opened => setAccessError(!opened)).catch(() => setAccessError(true));
  }

  function renderActions(url: string) {
    return <>
      {remoteMenu}
      <button className="icon-button github-open" title="Open on GitHub" aria-label="Open on GitHub"
        onClick={() => openUrl(url)}>
        <Icon name="githubOpen" size={16}/>
      </button>
    </>;
  }

  return <>
    <div className="git-toolbar github-toolbar" ref={toolbar}>
      <ProjectDropdown projects={projects} value={project.id} allowAll={false} label="GitHub project"
        onChange={id => {
          const selected = projects.find(item => item.id === id);
          if (selected) onProjectChange(selected.root);
        }}/>
      {repository && <>
        <span className="github-visibility" title={repository.fullName}>{repository.visibility}</span>
        <div className="model-setting-switch github-views" role="group" aria-label="GitHub view">
          {(['Code', 'Pull requests'] as const).map(name =>
            <button key={name} className={view === name ? 'active' : ''} aria-pressed={view === name}
              onClick={() => { if (view !== name) setSnapshotSha(undefined); setView(name); }}>
              <Icon name={name === 'Code' ? 'githubCode' : 'githubPullRequests'} size={14}/>
              {name}
              {name === 'Pull requests' && openCounts[repository.id] > 0 &&
                <span className="github-pull-count">{openCounts[repository.id]}</span>}
            </button>)}
          {selected && <button className={'github-detail-tab' + (view === 'Detail' ? ' active' : '')}
            aria-pressed={view === 'Detail'} title={'#' + selected.number + ' ' + selected.title}
            onClick={event => {
              // Both clicks run before dblclick. Keep the view from the first one.
              if (event.detail < 2) beforeDetailClick.current = view;
              setView('Detail');
            }}
            onDoubleClick={() => {
              setTab({scope, item: undefined});
              setView(beforeDetailClick.current === 'Code' ? 'Code' : 'Pull requests');
            }}>
            <Icon name={`pr${selected.status}`} size={14}/>
            <span>{selected.title}</span>
            <span>Detail</span>
          </button>}
        </div>
      </>}
    </div>
    {repository && view === 'Code'
      ? <GitHubCodeView key={repository.id} projectRoot={project.root} repository={repository} renderActions={renderActions}
          snapshotSha={tab.scope === scope ? snapshotSha : undefined} onExitSnapshot={() => setSnapshotSha(undefined)}
          onOpenCount={onOpenCount}
          onInaccessible={() => setResult({status: 'inaccessible'})}
          onOpen={(file, keep) => onGitHubFile(project, file, keep)}/>
      : repository && view === 'Detail' && selected
        ? <GitHubPullDetail key={selected.number} projectRoot={project.root} repository={repository} item={selected}
            login={login} renderActions={renderActions} openUrl={openUrl} onOpenCount={onOpenCount}
            onUpdate={updatePull} onBrowse={sha => { setSnapshotSha(sha); setView('Code'); }} manageAccess={manageAccess}/>
      : repository ? <GitHubPullRequestsView key={repository.id} projectRoot={project.root} repository={repository}
          login={login} renderActions={renderActions} onOpenCount={onOpenCount}
          onSelect={item => {
            const cached = pullSession(login, project.root, repository.id).details.get(item.number);
            if (cached) cached.section = '/files';
            updatePull(item);
            setView('Detail');
          }}
          manageAccess={manageAccess}/>
        : remoteMenu && <div className="git-toolbar">{remoteMenu}</div>}
    {repository && accessError && <div className="github-code-notice" role="alert">Could not open GitHub in your browser.</div>}
    {!repository && <div className="github-account" aria-live="polite">
      {(localError || remotes === null || remotes?.length === 0 || result) && <Icon name="github" size={64}/>}
      {content()}
    </div>}
    {settings && <GitRepositorySettings projectId={project.id} onClose={() => setSettings(false)}/>}
  </>;
}
