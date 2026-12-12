import {Fragment, useEffect, useRef, useState, type ReactNode} from 'react';
import {githubPreviewLimit, type GitHubBranch, type GitHubCodeError, type GitHubCommit, type GitHubDirectory,
  type GitHubEntry, type GitHubFile, type GitHubRepository} from '../shared/github';
import Icon from './Icon';
import ProjectDropdown from './ProjectDropdown';
import {usePanelWindow} from './PanelPortal';
import './GitHubCodeView.css';

const refreshInterval = 5 * 60_000;
const errors: Record<GitHubCodeError, string> = {
  inaccessible: 'Unable to access repository',
  offline: 'Unable to load GitHub data. Try refreshing.',
  limited: 'GitHub rate limit reached. Try again later.',
  binary: 'Binary files cannot be previewed.',
  large: 'Preview is limited to files up to 2 MB.',
  encoding: 'This file is not valid UTF-8.',
  truncated: 'This directory is too large for GitHub to list.'
};

const timeFormat = new Intl.RelativeTimeFormat('en', {numeric: 'auto'});
function CommitTime({date, now}: {date: string; now: number}) {
  const time = Date.parse(date);
  if (!Number.isFinite(time)) return null;
  const age = Math.max(0, (now - time) / 1000);
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]] as const;
  const unit = units.find(([, seconds]) => age >= seconds);
  return <time dateTime={date} title={new Date(time).toLocaleString()}>
    {unit ? timeFormat.format(-Math.floor(age / unit[1]), unit[0]) : 'just now'}
  </time>;
}

function CommitHeader({commit, now}: {commit: GitHubCommit; now: number}) {
  const [failed, setFailed] = useState(false);
  return <div className="github-last-commit">
    {commit.avatar && !failed
      ? <img width={18} height={18} src={commit.avatar} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>
      : <Icon name="github" size={17}/>}
    <strong title={commit.author}>{commit.author}</strong>
    <span className="github-message" title={commit.message}>{commit.message}</span>
    <span className="github-commit-meta">
      <code title={commit.sha}>{commit.sha.slice(0, 7)}</code>
      <CommitTime date={commit.date} now={now}/>
    </span>
  </div>;
}

interface ListingProps {
  repo: string;
  branch: GitHubBranch;
  directory: GitHubDirectory;
  revision: number;
  onNavigate: (path: string) => void;
  onOpen: (file: GitHubFile, keep: boolean) => void;
  onInaccessible: () => void;
}

function Listing({repo, branch, directory, revision, onNavigate, onOpen, onInaccessible}: ListingProps) {
  const panel = usePanelWindow();
  const list = useRef<HTMLDivElement>(null);
  const [commits, setCommits] = useState(new Map<string, GitHubCommit | null>());
  const [error, setError] = useState<GitHubCodeError>();
  const [opening, setOpening] = useState('');
  const [now, setNow] = useState(Date.now);
  const fileRequest = useRef(0);
  // Tab selection or pinning may change while a blob is downloading.
  const openInEditor = useRef(onOpen);
  openInEditor.current = onOpen;
  const {entries, path, commit} = directory;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => { clearInterval(timer); fileRequest.current++; };
  }, []);

  // GitHub's tree endpoint doesn't include per-path history. Only request visible
  // rows, and stop dequeuing work as soon as the user navigates elsewhere.
  useEffect(() => {
    const root = list.current!;
    const pending = new Set<string>();
    const seen = new Set<string>();
    let stopped = false;
    let running = 0;
    setError(undefined);
    function next() {
      while (!stopped && running < 2 && pending.size) {
        const item = pending.values().next().value!;
        pending.delete(item);
        seen.add(item);
        running++;
        void window.revu.github.latestCommit(repo, branch.sha, item).then(response => {
          if (stopped) return;
          if ('error' in response) {
            setError(response.error);
            stopped = true;
          } else {
            setCommits(current => new Map(current).set(item, response.data));
          }
        }).catch(() => {
          if (!stopped) setError('offline');
          stopped = true;
        }).finally(() => { running--; next(); });
      }
    }
    const observer = new panel.IntersectionObserver(changes => {
      for (const change of changes) {
        const item = (change.target as HTMLElement).dataset.path!;
        if (change.isIntersecting && !seen.has(item)) pending.add(item);
        else pending.delete(item);
      }
      next();
    }, {root});
    root.querySelectorAll('[data-path]').forEach(row => observer.observe(row));
    return () => { stopped = true; observer.disconnect(); };
  }, [panel, repo, branch.sha, revision]);

  async function open(entry: GitHubEntry, keep: boolean) {
    const request = ++fileRequest.current;
    setError(undefined);
    setOpening('');
    if (entry.type === 'tree') return onNavigate(entry.path);
    if ((entry.size ?? 0) > githubPreviewLimit) return setError('large');
    setOpening(entry.path);
    try {
      const result = await window.revu.github.blob(repo, entry.sha);
      if (request !== fileRequest.current) return;
      if ('error' in result) {
        if (result.error === 'inaccessible') onInaccessible();
        else setError(result.error);
        return;
      }
      openInEditor.current({repository: repo, branch: branch.name, path: entry.path, sha: entry.sha, text: result.data}, keep);
    } catch {
      if (request === fileRequest.current) setError('offline');
    } finally {
      if (request === fileRequest.current) setOpening('');
    }
  }

  return <>
    {error && <div className="github-code-notice" role="alert">{errors[error]}</div>}
    <div className="github-list" ref={list} data-panel-scroll>
      <div className="github-table">
        {commit && <CommitHeader commit={commit} now={now}/>}
        {entries.map(entry => {
          const folder = entry.type === 'tree';
          const submodule = entry.type === 'commit';
          const name = path ? entry.path.slice(path.length + 1) : entry.path;
          const latest = commits.get(entry.path);
          return <button key={entry.path} className="github-entry" data-path={entry.path} data-panel-anchor
            title={submodule ? 'Submodule · ' + entry.path : entry.path}
            disabled={submodule} aria-busy={opening === entry.path}
            onClick={event => void open(entry, event.detail >= 2)}>
            <span className={folder || submodule ? 'github-entry-name github-folder' : 'github-entry-name'}>
              <Icon name={folder || submodule ? 'githubFolder' : 'githubFile'} size={16}/>
              <span>{name}{submodule && ' @ ' + entry.sha.slice(0, 7)}</span>
            </span>
            <span className="github-message" title={latest?.message}>{latest?.message}</span>
            {latest && <CommitTime date={latest.date} now={now}/>}
          </button>;
        })}
        {!entries.length && <p className="sidebar-empty">Empty directory</p>}
      </div>
    </div>
  </>;
}

interface ViewProps {
  repository: GitHubRepository;
  remoteMenu: ReactNode;
  onOpen: ListingProps['onOpen'];
  onInaccessible: () => void;
}

export default function GitHubCodeView({repository, remoteMenu, onOpen, onInaccessible}: ViewProps) {
  const repo = repository.fullName;
  const [branches, setBranches] = useState<GitHubBranch[]>([]);
  const [name, setName] = useState(repository.defaultBranch);
  const [path, setPath] = useState('');
  const [snapshot, setSnapshot] = useState<{sha: string; directory: GitHubDirectory}>();
  const [error, setError] = useState<GitHubCodeError>();
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  const [revision, setRevision] = useState(0);
  const branch = branches.find(item => item.name === name) ?? branches[0];
  const directory = snapshot && snapshot.sha === branch?.sha && snapshot.directory.path === path ? snapshot.directory : undefined;
  const inaccessible = useRef(onInaccessible);
  inaccessible.current = onInaccessible;

  useEffect(() => {
    const timer = setInterval(() => setRefresh(value => value + 1), refreshInterval);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    setRefreshing(true);
    setError(undefined);
    void window.revu.github.branches(repo).then(response => {
      if (!active) return;
      if ('error' in response) {
        if (response.error === 'inaccessible') inaccessible.current();
        else setError(response.error);
        return;
      }
      const list = response.data;
      setBranches(list);
      setName(previous => list.some(b => b.name === previous) ? previous
        : list.find(b => b.name === repository.defaultBranch)?.name ?? list[0]?.name ?? repository.defaultBranch);
      setRevision(value => value + 1);
    }).catch(() => { if (active) setError('offline'); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [repo, repository.defaultBranch, refresh]);

  useEffect(() => {
    if (!branch) return;
    let active = true;
    setError(undefined);
    void window.revu.github.directory(repo, branch.sha, path).then(response => {
      if (!active) return;
      if ('error' in response) {
        if (response.error === 'inaccessible') inaccessible.current();
        else setError(response.error);
        return;
      }
      setSnapshot({sha: branch.sha, directory: response.data});
      setPath(response.data.path);
    }).catch(() => { if (active) setError('offline'); });
    return () => { active = false; };
  }, [repo, branch?.sha, path, revision]);

  function navigate(next: string) {
    if (path === next) return;
    setPath(next);
  }

  const parts = path ? path.split('/') : [];
  const busy = refreshing || (!!branch && !directory && !error);
  return <>
    <div className="git-toolbar github-branch-bar">
      {branch && <>
        <ProjectDropdown projects={branches.map(item => ({id: item.name, name: item.name}))}
          value={branch.name} allowAll={false} label="GitHub branch" icon="githubBranch"
          onChange={setName}/>
        <span className="github-branch-count" title={branches.length + ' branches'}>
          <Icon name="githubBranch" size={14}/>{branches.length}
          <span>{branches.length === 1 ? 'Branch' : 'Branches'}</span>
        </span>
      </>}
      {remoteMenu}
      <button className="icon-button github-refresh" title="Refresh" aria-label="Refresh" disabled={busy}
        onClick={() => setRefresh(value => value + 1)}><Icon name="githubRefresh" size={16}/></button>
    </div>
    {error && <div className="github-code-notice" role="alert">{errors[error]}</div>}
    {branch && <nav className="github-breadcrumb" aria-label="Repository path">
      {[repository.name, ...parts].map((part, index) => <Fragment key={index}>
        {index > 0 && <span>/</span>}
        <button disabled={index === parts.length} title={part} onClick={() => navigate(parts.slice(0, index).join('/'))}>{part}</button>
      </Fragment>)}
    </nav>}
    {branch && directory
      ? <Listing key={JSON.stringify([branch.name, branch.sha, directory.path])} repo={repo} branch={branch}
          directory={directory} revision={revision} onOpen={onOpen} onNavigate={navigate} onInaccessible={onInaccessible}/>
      : !error && <p className="sidebar-empty">{!refreshing && !branches.length ? 'This repository is empty' : 'Loading code…'}</p>}
  </>;
}
