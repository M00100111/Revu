import type {GitHubCommit} from '../shared/github';
import type {ChangedFile, FileComparison, ReviewThread} from '../shared/githubChanges';

export type ChangeSelection = {kind: 'all'} | {kind: 'since'} | {kind: 'range'; anchor: string; end: string};
export const allChanges: ChangeSelection = {kind: 'all'};
export function commitSelection(anchor: string, end = anchor): ChangeSelection {
  return {kind: 'range', anchor, end};
}

export function commitCountLabel(count: number) {
  return count + (count === 1 ? ' commit' : ' commits');
}

export function sinceLastReview(commits: GitHubCommit[], last: string | null | undefined, head: string, more: boolean) {
  if (last === null) return {label: 'Not reviewed yet'};
  if (last === head) return {label: 'No new changes'};
  if (more) return {label: 'Loading commits…'};
  const index = commits.findIndex(commit => commit.sha === last);
  const count = commits.length - index - 1;
  if (!last || index < 0 || !count) return {label: 'Unavailable'};
  return {label: commitCountLabel(count), comparison: {kind: 'compare', base: last, head} as const};
}

// Keep the clicked anchor even for backwards selections. Only normalize the API boundaries.
export function selectedSpan(commits: GitHubCommit[], selection: ChangeSelection, baseSha: string) {
  if (selection.kind !== 'range') return;
  const a = commits.findIndex(commit => commit.sha === selection.anchor);
  const b = commits.findIndex(commit => commit.sha === selection.end);
  if (a < 0 || b < 0) return;
  const first = Math.min(a, b);
  const last = Math.max(a, b);
  const start = commits[first];
  const head = commits[last].sha;
  const base = start.firstParent ?? commits[first - 1]?.sha;
  const comparison: FileComparison = first === last ? {kind: 'commit', sha: head}
    : {kind: 'compare', base: base ?? baseSha, head};
  return {first, last, comparison, label: first === last ? head.slice(0, 7) : commitCountLabel(last - first + 1)};
}

export function threadSelections(thread: ReviewThread, selection: ChangeSelection, commits: GitHubCommit[]) {
  if (!thread.outdated) return selection.kind === 'all' ? [selection] : [selection, allChanges];
  const sha = thread.originalSha;
  const index = commits.findIndex(commit => commit.sha === sha);
  if (!sha || index < 0) return [];
  return index ? [commitSelection(commits[0].sha, sha), commitSelection(sha)] : [commitSelection(sha)];
}

export function threadFile(files: ChangedFile[], path: string) {
  return files.find(file => file.path === path) ??
    files.find(file => file.status === 'RENAMED' && file.previousPath === path);
}

// Reviewed state belongs to the path on the PR, even when displaying older file lists.
export function withViewed(files: ChangedFile[], current: ChangedFile[] | undefined) {
  const states = new Map(current?.map(file => [file.path, file.viewed]));
  return files.map(file => ({...file, viewed: states.get(file.path)}));
}

export function viewedProgress(files: ChangedFile[]) {
  let total = 0, viewed = 0;
  for (const file of files) {
    if (!file.viewed) continue;
    total++;
    if (file.viewed === 'VIEWED') viewed++;
  }
  return {total, viewed};
}
