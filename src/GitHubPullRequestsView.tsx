import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {githubRefreshInterval, type GitHubCodeError, type GitHubRepository} from '../shared/github';
import {pullCategories, pullListUrl, type PullCategory, type PullFilter, type PullRequestItem,
  type PullRequestPage} from '../shared/githubPullRequests';
import {appendPullPage, pullList, pullSession, type PullSession} from './githubPullSession';
import Icon, {type IconName} from './Icon';
import ProjectDropdown from './ProjectDropdown';
import {usePanelWindow} from './PanelPortal';
import './GitHubPullRequestsView.css';

const categoryIcons: Record<PullCategory, IconName> = {
  all: 'prAll', authored: 'prAuthored', assigned: 'prAssigned', involves: 'prInvolves', review: 'prReview'
};
const choices = (Object.keys(pullCategories) as PullCategory[]).map(id =>
  ({id, name: pullCategories[id].label, icon: categoryIcons[id]}));

interface Props {
  login: string;
  projectRoot: string;
  repository: GitHubRepository;
  renderActions: (url: string) => ReactNode;
  onSelect: (item: PullRequestItem) => void;
  onOpenCount: (count: number) => void;
  manageAccess: () => void;
}

function PullRow({item, onOpen}: {item: PullRequestItem; onOpen: () => void}) {
  const [failed, setFailed] = useState(false);
  return <button className="github-pr-row" data-panel-anchor onClick={onOpen}>
    <span className="github-pr-icon" data-status={item.status} title={item.status} aria-label={item.status}>
      <Icon name={`pr${item.status}`} size={16}/>
    </span>
    <span className="github-pr-info">
      <span className="github-pr-primary">
        <span className="github-pr-title" title={item.title}>{item.title}</span>
        <span className="github-pr-number">#{item.number}</span>
      </span>
      <span className="github-pr-author">· {item.author}</span>
      {item.owner && <span className="github-pr-owner">Owner</span>}
    </span>
    <span className="github-pr-comments"><Icon name="prComments" size={14}/>{item.comments}</span>
    {item.avatar && !failed
      ? <img src={item.avatar} alt={item.author} title={item.author} width={18} height={18}
          referrerPolicy="no-referrer" onError={() => setFailed(true)}/>
      : <span className="github-pr-avatar" title={item.author}><Icon name="prAssigned" size={16}/></span>}
  </button>;
}

export default function GitHubPullRequestsView(props: Props) {
  const {repository, login, projectRoot} = props;
  const session = pullSession(login, projectRoot, repository.id);
  const [filter, setFilter] = useState(session.filter);

  function change(next: PullFilter) {
    if (filter.category === next.category && filter.state === next.state) return;
    session.filter = next;
    setFilter(next);
  }

  return <PullListView key={filter.category + filter.state} {...props} session={session} filter={filter} change={change}/>;
}

interface ListProps extends Props {
  session: PullSession;
  filter: PullFilter;
  change: (next: PullFilter) => void;
}

function PullListView({repository, login, session, filter, change, renderActions, onSelect, onOpenCount, manageAccess}: ListProps) {
  const panel = usePanelWindow();
  const root = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const cache = pullList(session, filter);
  const [data, setData] = useState(cache.data);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<GitHubCodeError>();
  const request = useRef<AbortController | null>(null);
  const repo = repository.fullName;

  const load = useCallback(async (more: boolean) => {
    if (request.current) return;
    const previous = cache.data;
    if (more && !previous?.next) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      let page: PullRequestPage | undefined = more ? previous : undefined;
      // Keep cached rows visible while rebuilding the pages covering the scroll position.
      const rowHeight = root.current?.querySelector<HTMLElement>('.github-pr-row')?.offsetHeight;
      const depth = () => rowHeight ? Math.ceil((cache.scrollTop + (root.current?.clientHeight ?? 0)) / rowHeight) : 0;
      do {
        const result = await window.revu.github.pullRequests(repo, filter, page?.next ?? undefined);
        if (controller.signal.aborted) return;
        if ('error' in result) {
          if (result.error === 'inaccessible') {
            for (const list of session.lists.values()) list.data = undefined;
            for (const detail of session.details.values()) detail.data = undefined;
            onOpenCount(0);
            setData(undefined);
          }
          setError(result.error);
          return;
        }
        page = page ? appendPullPage(page, result.data) : result.data;
      } while (!more && page.next && page.items.length < depth() && page.items.length < (previous?.items.length ?? 0));
      cache.data = page;
      setData(page);
      onOpenCount(page.allOpen);
    } catch {
      if (!controller.signal.aborted) setError('offline');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [cache, session, filter, repo, onOpenCount]);

  useLayoutEffect(() => {
    if (root.current) root.current.scrollTop = cache.scrollTop;
  }, [cache]);

  useEffect(() => {
    if (cache.data) onOpenCount(cache.data.allOpen);
    void load(false);
    const timer = setInterval(() => void load(false), githubRefreshInterval);
    return () => {
      clearInterval(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [load, cache, onOpenCount]);

  useEffect(() => {
    if (!data?.next || busy || error || !bottom.current) return;
    const observer = new panel.IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void load(true);
    }, {root: root.current});
    observer.observe(bottom.current);
    return () => observer.disconnect();
  }, [data, panel, load, busy, error]);

  return <>
    <div className="git-toolbar github-pr-tools">
      <div className="github-pr-filters">
        <ProjectDropdown label="Pull request category" projects={choices} value={filter.category}
          allowAll={false} icon={categoryIcons[filter.category]} title={pullCategories[filter.category].label}
          onChange={category => change({...filter, category: category as PullCategory})}/>
        <div className="model-setting-switch github-pr-states" role="group" aria-label="Pull request state">
          {(['open', 'closed'] as const).map(state =>
            <button key={state} className={filter.state === state ? 'active' : ''} aria-pressed={filter.state === state}
              onClick={() => change({...filter, state})}>
              {state === 'open' ? 'Open' : 'Closed'}{data && <span>{data[state]}</span>}
            </button>)}
        </div>
      </div>
      {renderActions(pullListUrl(repository.htmlUrl, filter, login))}
      <button className="icon-button github-refresh" title="Refresh" aria-label="Refresh" disabled={busy}
        onClick={() => void load(false)}><Icon name="githubRefresh" size={16}/></button>
    </div>
    {error && <div className="github-code-notice" role="alert">
      {error === 'limited' ? 'GitHub rate limit reached. Try again later.'
        : error === 'inaccessible' ? 'Unable to access pull requests.' : 'Unable to load pull requests.'}
      {error === 'inaccessible' && <button className="github-pr-access" onClick={manageAccess}>Manage access</button>}
    </div>}
    <div className="github-pr-list" ref={root} data-panel-scroll aria-busy={busy}
      onScroll={event => { cache.scrollTop = event.currentTarget.scrollTop; }}>
      {data?.items.length ? <div className="github-table">
        {data.items.map(item => <PullRow item={item} key={item.number}
          onOpen={() => onSelect(item)}/>)}
        {data.next && <div ref={bottom} className="github-pr-more">{busy && 'Loading…'}</div>}
      </div> : !error && <p>{data ? 'No pull requests matched your search' : 'Loading pull requests…'}</p>}
    </div>
  </>;
}
