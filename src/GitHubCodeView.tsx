import {Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {githubHistoryBatchSize, githubPreviewLimit, githubRefreshInterval, githubTreeUrl, sortGitHubBranches,
  type GitHubBranch, type GitHubCodeError, type GitHubCommit, type GitHubDirectory, type GitHubEntryCommit,
  type GitHubEntry, type GitHubFile, type GitHubRepository} from '../shared/github';
import Icon from './Icon';
import ProjectDropdown from './ProjectDropdown';
import CommitTime from './GitHubCommitTime';
import GitHubPushNotices from './GitHubPushNotices';
import {usePanelWindow} from './PanelPortal';
import './GitHubCodeView.css';

const scrollPositions = new Map<string, number>();

function readLocation(key: string, defaultBranch: string): {branch: string; path: string} {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof saved?.branch === 'string' && typeof saved.path === 'string') {
      return {branch: saved.branch, path: saved.path};
    }
  } catch { /* Ignore invalid or unavailable local storage. */ }
  return {branch: defaultBranch, path: ''};
}

const errors: Record<GitHubCodeError, string> = {
  inaccessible: 'Unable to access repository',
  offline: 'Unable to load GitHub data. Try refreshing.',
  limited: 'GitHub rate limit reached. Try again later.',
  binary: 'Binary files cannot be previewed.',
  large: 'Preview is limited to files up to 2 MB.',
  encoding: 'This file is not valid UTF-8.',
  truncated: 'This directory is too large for GitHub to list.'
};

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
  scrollKey: string;
  repo: string;
  branch: GitHubBranch;
  directory: GitHubDirectory;
  revision: number;
  onNavigate: (path: string) => void;
  onOpen: (file: GitHubFile, keep: boolean) => void;
  onInaccessible: () => void;
}

function Listing({scrollKey, repo, branch, directory, revision, onNavigate, onOpen, onInaccessible}: ListingProps) {
  const panel = usePanelWindow();
  const list = useRef<HTMLDivElement>(null);
  const [commits, setCommits] = useState(new Map<string, GitHubEntryCommit | null>());
  const [error, setError] = useState<GitHubCodeError>();
  const [opening, setOpening] = useState('');
  const [now, setNow] = useState(Date.now);
  const fileRequest = useRef(0);
  // Tab selection or pinning may change while a blob is downloading.
  const openInEditor = useRef(onOpen);
  openInEditor.current = onOpen;
  const {entries, path, commit} = directory;
  // Restore before observing visible rows, including when a refresh changes the SHA.
  useLayoutEffect(() => {
    list.current!.scrollTop = scrollPositions.get(scrollKey) ?? 0;
  }, [scrollKey]);

  // PanelPortal detaches its host before child cleanup, so record while mounted.
  function rememberScroll(root: HTMLDivElement) {
    if (root.scrollTop) scrollPositions.set(scrollKey, root.scrollTop);
    else scrollPositions.delete(scrollKey);
  }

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
    let running = false;
    let timer: number | undefined;
    setError(undefined);
    async function next() {
      if (stopped || running || !pending.size) return;
      running = true;
      const paths = [...pending].slice(0, githubHistoryBatchSize);
      for (const path of paths) {
        pending.delete(path);
        seen.add(path);
      }
      try {
        const response = await window.revu.github.entryCommits(repo, branch.sha, paths);
        if (stopped) return;
        if ('error' in response) {
          setError(response.error);
          stopped = true;
          return;
        }
        setCommits(current => {
          const updated = new Map(current);
          paths.forEach((path, index) => updated.set(path, response.data[index]));
          return updated;
        });
      } catch {
        if (!stopped) setError('offline');
        stopped = true;
      } finally {
        running = false;
        if (!stopped && pending.size) void next();
      }
    }
    const observer = new panel.IntersectionObserver(changes => {
      for (const change of changes) {
        const item = (change.target as HTMLElement).dataset.path!;
        if (change.isIntersecting && !seen.has(item)) pending.add(item);
        else pending.delete(item);
      }
      panel.clearTimeout(timer);
      if (pending.size && !running) timer = panel.setTimeout(next, 60);
    }, {root});
    root.querySelectorAll('[data-path]').forEach(row => observer.observe(row));
    return () => { stopped = true; panel.clearTimeout(timer); observer.disconnect(); };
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
    <div className="github-list" ref={list} data-panel-scroll onScroll={event => rememberScroll(event.currentTarget)}>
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
  snapshotSha?: string;
  onExitSnapshot: () => void;
  projectRoot: string;
  onOpenCount: (count: number) => void;
  repository: GitHubRepository;
  renderActions: (url: string) => ReactNode;
  openUrl: (url: string) => void;
  onOpen: ListingProps['onOpen'];
  onInaccessible: () => void;
}

export default function GitHubCodeView({projectRoot, repository, renderActions, openUrl, onOpen, onInaccessible, onOpenCount,
  snapshotSha, onExitSnapshot}: ViewProps) {
  const repo = repository.fullName;
  const panel = usePanelWindow();
  const lastRefresh = useRef(0);
  const storageKey = 'revu-github-code:' + JSON.stringify([projectRoot, repository.id]);
  const [initial] = useState(() => readLocation(storageKey, repository.defaultBranch));
  const [branches, setBranches] = useState<GitHubBranch[]>([]);
  const [name, setName] = useState(initial.branch);
  const [path, setPath] = useState(snapshotSha ? '' : initial.path);
  const [snapshot, setSnapshot] = useState<{sha: string; directory: GitHubDirectory}>();
  const [error, setError] = useState<GitHubCodeError>();
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  const [revision, setRevision] = useState(0);
  const branch = snapshotSha ? {name: snapshotSha.slice(0, 7), sha: snapshotSha}
    : branches.find(item => item.name === name) ?? branches[0];
  const directory = snapshot && snapshot.sha === branch?.sha && snapshot.directory.path === path ? snapshot.directory : undefined;
  const inaccessible = useRef(onInaccessible);
  inaccessible.current = onInaccessible;

  useEffect(() => {
    if (snapshotSha || !branch || !directory) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({branch: branch.name, path: directory.path}));
    } catch { /* Browsing still works if storage is full. */ }
  }, [storageKey, snapshotSha, branch?.name, directory?.path]);

  useEffect(() => {
    if (snapshotSha) return;
    const timer = setInterval(() => setRefresh(value => value + 1), githubRefreshInterval);
    return () => clearInterval(timer);
  }, [snapshotSha]);

  useEffect(() => {
    if (snapshotSha) return;
    return window.revu.github.onPushRefresh(fullName => {
      if (fullName.toLowerCase() === repo.toLowerCase()) setRefresh(value => value + 1);
    });
  }, [repo, snapshotSha]);

  useEffect(() => {
    if (snapshotSha || panel === window) return;
    const onFocus = () => {
      if (Date.now() - lastRefresh.current > 30_000) setRefresh(value => value + 1);
    };
    panel.addEventListener('focus', onFocus);
    return () => panel.removeEventListener('focus', onFocus);
  }, [panel, snapshotSha]);

  // A missing PR permission must not prevent browsing code.
  useEffect(() => {
    let active = true;
    void window.revu.github.openPullCount(repo).then(result => {
      if (active && 'data' in result) onOpenCount(result.data);
    }).catch(() => {});
    return () => { active = false; };
  }, [repo, refresh, onOpenCount]);

  useEffect(() => {
    let active = true;
    lastRefresh.current = Date.now();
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
      setBranches(sortGitHubBranches(list, repository.defaultBranch));
      setName(previous => list.some(b => b.name === previous) ? previous
        : list.find(b => b.name === repository.defaultBranch)?.name ?? list[0]?.name ?? repository.defaultBranch);
      if (!snapshotSha) setRevision(value => value + 1);
    }).catch(() => { if (active) setError('offline'); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [repo, repository.defaultBranch, refresh, snapshotSha]);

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
  const refreshLabel = snapshotSha ? 'Switch to default branch and refresh' : 'Refresh';
  function refreshCode() {
    if (snapshotSha) {
      // Wait for the fresh branch tip before resolving the snapshot's current path.
      setBranches([]);
      setName(repository.defaultBranch);
      onExitSnapshot();
    }
    setRefresh(value => value + 1);
  }

  return <>
    <div className="git-toolbar github-branch-bar">
      {branch && <>
        <ProjectDropdown projects={branches.map(item => ({
          id: item.name, name: item.name, badge: item.name === repository.defaultBranch ? 'Default' : undefined
        }))}
          value={snapshotSha ? '' : branch.name} allowAll={false} label="GitHub branch"
          icon={snapshotSha ? 'prCommits' : 'githubBranch'} title={snapshotSha}
          displayName={snapshotSha ? branch.name : undefined}
          onChange={next => { setName(next); if (snapshotSha) onExitSnapshot(); }}/>
        <span className="github-branch-count" title={branches.length + ' branches'}>
          <Icon name="githubBranch" size={14}/>{branches.length}
          <span>{branches.length === 1 ? 'Branch' : 'Branches'}</span>
        </span>
      </>}
      {renderActions(githubTreeUrl(repository, snapshotSha ?? branch?.name, path))}
      <button className="icon-button github-refresh" title={refreshLabel} aria-label={refreshLabel} disabled={busy}
        onClick={refreshCode}><Icon name="githubRefresh" size={16}/></button>
    </div>
    {error && <div className="github-code-notice" role="alert">{errors[error]}</div>}
    {!snapshotSha && branches.length > 1 && <GitHubPushNotices repository={repository} branches={branches} openUrl={openUrl}/>}
    {branch && <nav className="github-breadcrumb" aria-label="Repository path">
      {[repository.name, ...parts].map((part, index) => <Fragment key={index}>
        {index > 0 && <span>/</span>}
        <button disabled={index === parts.length} title={part} onClick={() => navigate(parts.slice(0, index).join('/'))}>{part}</button>
      </Fragment>)}
    </nav>}
    {branch && directory
      ? <Listing key={JSON.stringify([branch.name, branch.sha, directory.path])} repo={repo} branch={branch}
          scrollKey={JSON.stringify([storageKey, snapshotSha ? {snapshotSha} : branch.name, directory.path])}
          directory={directory} revision={revision} onOpen={onOpen} onNavigate={navigate} onInaccessible={onInaccessible}/>
      : !error && <p className="sidebar-empty">{!refreshing && !branches.length ? 'This repository is empty' : 'Loading code…'}</p>}
  </>;
}
