import type {PullCommitPage, PullFilter, PullRequestItem, PullRequestPage} from '../shared/githubPullRequests';
import type {ChangesMemory} from './GitHubFilesChanged';

interface PullList {
  data?: PullRequestPage;
  scrollTop: number;
}

export type GitHubView = 'Code' | 'Pull requests' | 'Detail';
interface RepositoryTabs {
  view: GitHubView;
  selected?: PullRequestItem;
  snapshotSha?: string;
}

// The sidebar unmounts when another activity opens. Keep its tabs alongside
// the existing per-repository list, timeline and Files changed memories.
export class PullSession {
  filter: PullFilter = {category: 'all', state: 'open'};
  readonly lists = new Map<string, PullList>();
  readonly details = new Map<number, PullDetailCache>();
  private tabs: RepositoryTabs = {view: 'Code'};
  private listeners = new Set<() => void>();

  snapshot = () => this.tabs;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(tabs: RepositoryTabs) {
    this.tabs = tabs;
    for (const listener of this.listeners) listener();
  }

  activate(view: GitHubView) {
    if (view === this.tabs.view || (view === 'Detail' && !this.tabs.selected)) return;
    this.publish({view, selected: this.tabs.selected, snapshotSha: view === 'Detail' ? this.tabs.snapshotSha : undefined});
  }

  browse(snapshotSha?: string) {
    this.publish({view: 'Code', selected: this.tabs.selected, snapshotSha});
  }

  openPull(item: PullRequestItem) {
    // An explicit list click opens Files changed. Restoring the same tab does not.
    pullDetail(this, item.number).section = '/files';
    this.publish({view: 'Detail', selected: item});
  }

  updatePull = (item: PullRequestItem) => {
    if (this.tabs.selected?.number === item.number) this.publish({...this.tabs, selected: item});
  };

  closePull(previous: GitHubView) {
    const {selected, snapshotSha} = this.tabs;
    if (!selected) return;
    const changes = this.details.get(selected.number)?.changes;
    if (changes) changes.chunks = undefined;
    this.publish(previous === 'Code' ? {view: 'Code', snapshotSha} : {view: 'Pull requests'});
  }
}

export interface PullDetailCache {
  data?: PullCommitPage;
  section?: '/commits' | '/files';
  changes?: ChangesMemory;
  scrollTop: number;
}

export function clearPullDetails(session: PullSession) {
  for (const cache of session.details.values()) {
    cache.data = undefined;
    cache.changes = undefined;
  }
}

const sessions = new Map<string, PullSession>();

export function clearPullSessions() {
  sessions.clear();
}

export function pullSession(login: string, root: string, repositoryId: number) {
  const key = JSON.stringify([login, root, repositoryId]);
  let session = sessions.get(key);
  if (!session) {
    session = new PullSession();
    sessions.set(key, session);
  }
  return session;
}

export function pullList(session: PullSession, filter: PullFilter) {
  const key = filter.category + '/' + filter.state;
  let list = session.lists.get(key);
  if (!list) {
    list = {scrollTop: 0};
    session.lists.set(key, list);
  }
  return list;
}

export function appendPullPage(previous: PullRequestPage, page: PullRequestPage): PullRequestPage {
  const unique = new Map(previous.items.map(item => [item.number, item]));
  for (const item of page.items) unique.set(item.number, item);
  return {...page, items: [...unique.values()], next: page.next === previous.next ? null : page.next};
}

export function pullDetail(session: PullSession, number: number) {
  const entry = session.details.get(number) ?? {scrollTop: 0};
  session.details.delete(number);
  if (session.details.size >= 10) session.details.delete(session.details.keys().next().value!);
  session.details.set(number, entry);
  return entry;
}

export function sameHistory(first: PullCommitPage, next: PullCommitPage) {
  return first.detail.headSha === next.detail.headSha && first.detail.baseSha === next.detail.baseSha &&
    first.detail.commitCount === next.detail.commitCount;
}

export function appendCommits(previous: PullCommitPage, page: PullCommitPage): PullCommitPage {
  const unique = new Map(previous.commits.map(commit => [commit.sha, commit]));
  for (const commit of page.commits) unique.set(commit.sha, commit);
  return {
    detail: {...page.detail, checks: previous.detail.checks},
    commits: [...unique.values()],
    next: page.next === previous.next ? null : page.next
  };
}
