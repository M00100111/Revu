import type {PullFilter, PullRequestPage} from '../shared/githubPullRequests';

interface PullList {
  data?: PullRequestPage;
  scrollTop: number;
}

export interface PullSession {
  filter: PullFilter;
  lists: Map<string, PullList>;
}

const sessions = new Map<string, PullSession>();

export function clearPullSessions() {
  sessions.clear();
}

export function pullSession(login: string, root: string, repositoryId: number) {
  const key = JSON.stringify([login, root, repositoryId]);
  let session = sessions.get(key);
  if (!session) {
    session = {filter: {category: 'all', state: 'open'}, lists: new Map()};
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
