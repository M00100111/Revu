import type {GitHubCommit} from './github';

export const pullCategories = {
  all: {label: 'All pull requests', qualifier: ''},
  authored: {label: 'Authored by me', qualifier: 'author'},
  assigned: {label: 'Assigned to me', qualifier: 'assignee'},
  involves: {label: 'Involves me', qualifier: 'involves'},
  review: {label: 'Review requests', qualifier: 'review-requested'}
} as const;

export type PullCategory = keyof typeof pullCategories;
export type PullState = 'open' | 'closed';
export interface PullFilter {
  category: PullCategory;
  state: PullState;
}
export interface PullRequestItem {
  number: number;
  title: string;
  status: 'Open' | 'Closed' | 'Merged' | 'Draft';
  author: string;
  avatar?: string;
  owner: boolean;
  comments: number;
}
export interface PullRequestPage {
  items: PullRequestItem[];
  next: string | null;
  open: number;
  closed: number;
  allOpen: number;
}

export interface PullDetail extends PullRequestItem {
  base: string;
  baseSha: string;
  head: string;
  headSha: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  conversation?: number;
  commitCount: number;
  checks?: number;
  allOpen: number;
}

export interface PullCommitPage {
  detail: PullDetail;
  commits: GitHubCommit[];
  next: string | null;
}

export function diffBlocks(additions: number, deletions: number) {
  const total = additions + deletions || 1;
  const green = Math.floor(5 * additions / total);
  const red = Math.floor(5 * deletions / total);
  return Array.from({length: 5}, (_, i) => i < green ? 'added' : i < green + red ? 'deleted' : 'empty');
}

export function pullSearch({category, state}: PullFilter, login = '@me') {
  const qualifier = pullCategories[category].qualifier;
  return 'is:pr state:' + state + (qualifier ? ' ' + qualifier + ':' + login : '');
}

export function pullListUrl(htmlUrl: string, filter: PullFilter, login: string) {
  return htmlUrl + '/pulls?' + new URLSearchParams({q: pullSearch(filter, login) + ' sort:created-desc'});
}
