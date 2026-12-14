import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {githubRefreshInterval, type GitHubCodeError, type GitHubRepository} from '../shared/github';
import {diffBlocks, type PullDetail, type PullRequestItem} from '../shared/githubPullRequests';
import {appendCommits, clearPullDetails, pullDetail, pullSession, sameHistory} from './githubPullSession';
import GitHubFilesChanged, {changesMemory} from './GitHubFilesChanged';
import {commitSelection} from './githubChangeRanges';
import GitHubCommitTimeline from './GitHubCommitTimeline';
import Icon from './Icon';
import ProjectDropdown from './ProjectDropdown';
import {usePanelWindow} from './PanelPortal';
import './GitHubPullDetail.css';

interface Props {
  login: string;
  projectId: string;
  projectRoot: string;
  repository: GitHubRepository;
  item: PullRequestItem;
  renderActions: (url: string) => ReactNode;
  openUrl: (url: string) => void;
  onOpenCount: (count: number) => void;
  onUpdate: (item: PullRequestItem) => void;
  onBrowse: (sha: string) => void;
  manageAccess: () => void;
}

const sections = [
  {id: '', name: 'Conversation', icon: 'prConversation', count: 'conversation'},
  {id: '/commits', name: 'Commits', icon: 'prCommits', count: 'commitCount'},
  {id: '/checks', name: 'Checks', icon: 'prChecks', count: 'checks'},
  {id: '/files', name: 'Files changed', icon: 'prFilesChanged', count: 'changedFiles'}
] as const;

function BranchName({name}: {name: string}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    if (!await window.revu.copyText(name).catch(() => false)) return;
    window.clearTimeout(timer.current);
    setCopied(true);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  }

  return <button type="button" dir="ltr" title="Double-click to copy" aria-label={'Copy branch ' + name}
    data-copied={copied} onDoubleClick={copy} onClick={event => { if (event.detail === 0) void copy(); }}>
    {name}
  </button>;
}

function PullHeader({item, detail}: {item: PullRequestItem; detail?: PullDetail}) {
  const [failed, setFailed] = useState(false);
  const {title, number, author, avatar, status} = detail ?? item;
  const meta = useRef<HTMLDivElement>(null);
  const panel = usePanelWindow();
  useLayoutEffect(() => {
    const row = meta.current!;
    const fit = () => {
      row.dataset.fit = 'full';
      if (row.scrollWidth > row.clientWidth) row.dataset.fit = 'branches';
      if (row.scrollWidth > row.clientWidth) row.dataset.fit = 'status';
    };
    fit();
    const observer = new panel.ResizeObserver(fit);
    observer.observe(row);
    return () => observer.disconnect();
  }, [panel, author, avatar, failed, status, detail?.base, detail?.head]);
  return <section className="github-detail-header">
    <div className="github-detail-heading">
      <strong>{title} <span>#{number}</span></strong>
      {detail && <span className="github-diffstat">
        <span>+{detail.additions.toLocaleString('en-US')}</span>
        <span>-{detail.deletions.toLocaleString('en-US')}</span>
        <span aria-hidden="true">{diffBlocks(detail.additions, detail.deletions).map((kind, index) =>
          <i key={index} data-kind={kind}/>)}</span>
      </span>}
    </div>
    <div className="github-detail-meta" ref={meta}>
      <span className="github-detail-state" data-status={status}>
        <Icon name={`pr${status}`} size={13}/>{status}
      </span>
      <span className="github-detail-author">
        {avatar && !failed ? <img src={avatar} width={17} height={17} alt="" referrerPolicy="no-referrer"
          onError={() => setFailed(true)}/> : <Icon name="prAssigned" size={16}/>}
        {author}
      </span>
      {detail && <span className="github-detail-branches">
        <BranchName key={'base:' + detail.base} name={detail.base}/>
        ←
        <BranchName key={'head:' + detail.head} name={detail.head}/>
      </span>}
    </div>
  </section>;
}

export default function GitHubPullDetail({login, projectId, projectRoot, repository, item, renderActions, openUrl,
  onOpenCount, onUpdate, onBrowse, manageAccess}: Props) {
  const panel = usePanelWindow();
  const {number} = item;
  const repo = repository.fullName;
  const url = repository.htmlUrl + '/pull/' + number;
  const session = pullSession(login, projectRoot, repository.id);
  const [cache] = useState(() => pullDetail(session, number));
  const [data, setData] = useState(cache.data);
  const [section, setSection] = useState(cache.section ?? '/files');
  const [revision, setRevision] = useState(0);
  const files = section === '/files';
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<GitHubCodeError>();
  const root = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (more: boolean) => {
    const previous = cache.data;
    if (request.current || (more && !previous?.next)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      let page = more ? previous : undefined;
      let restarted = false;
      // A force push invalidates pagination cursors. Never join two different histories.
      do {
        const result = await window.revu.github.pullCommits(repo, number, page?.next ?? undefined);
        if (controller.signal.aborted) return;
        if ('error' in result) {
          if (result.error === 'inaccessible') {
            clearPullDetails(session);
            setData(undefined);
          }
          setError(result.error);
          return;
        }
        if (page && !sameHistory(page, result.data)) {
          if (restarted) throw new Error('Pull request changed during pagination');
          restarted = true;
          page = undefined;
          continue;
        }
        if (!page && previous && sameHistory(previous, result.data) && previous.commits.length > result.data.commits.length) {
          page = {...previous, detail: result.data.detail};
          break;
        }
        page = page ? appendCommits(page, result.data) : result.data;
        if (more && !restarted) break;
      } while (!page || (page.next && page.commits.length < (previous?.commits.length ?? 0)));
      cache.data = page;
      setData(page);
      onUpdate(page.detail);
      onOpenCount(page.detail.allOpen);
    } catch {
      if (!controller.signal.aborted) setError('offline');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [cache, session, repo, number, onUpdate, onOpenCount]);

  useLayoutEffect(() => {
    if (root.current) root.current.scrollTop = cache.scrollTop;
  }, [cache, files]);

  const refresh = useCallback(() => {
    setRevision(v => v + 1);
    void load(false);
  }, [load]);

  useEffect(() => {
    void load(false);
    const timer = setInterval(refresh, githubRefreshInterval);
    return () => {
      clearInterval(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [load, refresh]);

  useEffect(() => {
    if (!data?.next || busy || error) return;
    if (files) {
      void load(true);
      return;
    }
    if (!bottom.current) return;
    const observer = new panel.IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void load(true);
    }, {root: root.current});
    observer.observe(bottom.current);
    return () => observer.disconnect();
  }, [data, busy, error, panel, load, files]);

  function navigate(id: string, sha?: string) {
    if (id !== '/commits' && id !== '/files') return openUrl(url + id);
    if (sha) {
      const memory = changesMemory(cache);
      const previous = memory.selection;
      if (previous.kind !== 'range' || previous.anchor !== sha || previous.end !== sha) memory.chunks = undefined;
      memory.selection = commitSelection(sha);
      const tree = memory.trees.get(sha);
      if (tree) tree.filter = '';
    }
    cache.section = id;
    setSection(id);
  }

  const choices = sections.map(section => ({...section, badge: data?.detail[section.count]?.toString()}));
  return <>
    <div className="git-toolbar github-pr-tools github-detail-tools">
      <ProjectDropdown label="Pull request page" projects={choices} icon={files ? 'prFilesChanged' : 'prCommits'} value={section}
        allowAll={false} showBadge onChange={navigate}/>
      {renderActions(url + section)}
      <button className="icon-button github-refresh" title="Refresh" aria-label="Refresh" disabled={busy}
        onClick={refresh}><Icon name="githubRefresh" size={16}/></button>
    </div>
    <PullHeader item={item} detail={data?.detail}/>
    {error && <div className="github-code-notice" role="alert">
      {error === 'limited' ? 'GitHub rate limit reached. Try again later.'
        : error === 'inaccessible' ? 'Unable to access pull request.' : 'Unable to load commits. Try refreshing.'}
      {error === 'inaccessible' && <button className="github-pr-access" onClick={manageAccess}>Manage access</button>}
    </div>}
    {files && data ? <GitHubFilesChanged login={login} projectId={projectId} repo={repo} url={url} data={data}
      memory={changesMemory(cache)} revision={revision} openUrl={openUrl} onReviewed={refresh} manageAccess={manageAccess}/>
    : <div className="github-commit-list" ref={root} data-panel-scroll aria-busy={busy}
      onScroll={event => { cache.scrollTop = event.currentTarget.scrollTop; }}>
      {data?.commits.length
        ? <GitHubCommitTimeline commits={data.commits} onSelect={sha => navigate('/files', sha)} onBrowse={onBrowse}/>
        : !error && <p className="sidebar-empty">{files ? 'Loading changed files…' : data ? 'No commits found' : 'Loading commits…'}</p>}
      {data?.next && <div ref={bottom} className="github-pr-more">{busy && 'Loading…'}</div>}
    </div>}
  </>;
}
