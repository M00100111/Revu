import type {PullCommitPage, PullFilter, PullRequestItem, PullRequestPage} from '../shared/githubPullRequests';
import type {ChangesMemory} from './GitHubFilesChanged';

interface PullList {
  data?: PullRequestPage;
  scrollTop: number;
}

export interface PullSession {
  filter: PullFilter;
  lists: Map<string, PullList>;
  details: Map<number, PullDetailCache>;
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

// Only the latest detail tab survives hiding and reopening the GitHub panel.
let recent: {scope: string; item: PullRequestItem} | undefined;
export function recentPull(scope: string) {
  return recent?.scope === scope ? recent.item : undefined;
}
export function rememberPull(scope: string, item?: PullRequestItem) {
  recent = item ? {scope, item} : undefined;
}

const sessions = new Map<string, PullSession>();

export function clearPullSessions() {
  sessions.clear();
  recent = undefined;
}

export function pullSession(login: string, root: string, repositoryId: number) {
  const key = JSON.stringify([login, root, repositoryId]);
  let session = sessions.get(key);
  if (!session) {
    session = {filter: {category: 'all', state: 'open'}, lists: new Map(), details: new Map()};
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
