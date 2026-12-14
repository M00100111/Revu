import type {ReviewThread} from '../shared/githubChanges';

// A pending reply does not move its published conversation out of its original group.
export function pendingOnly(thread: ReviewThread) {
  return !!thread.comments?.length && thread.comments.every(comment => comment.pending);
}

export function newestThreadFirst(a: ReviewThread, b: ReviewThread) {
  const left = Date.parse(a.date);
  const right = Date.parse(b.date);
  if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
  return Number.isFinite(right) ? right - left : -1;
}

const order = ['pending', 'unresolved', 'resolved'] as const;

export function conversationGroups(threads: readonly ReviewThread[]) {
  const groups: Record<typeof order[number], ReviewThread[]> = {pending: [], unresolved: [], resolved: []};
  for (const thread of threads) {
    const kind = pendingOnly(thread) ? 'pending' : thread.resolved ? 'resolved' : 'unresolved';
    groups[kind].push(thread);
  }
  return order.filter(kind => kind !== 'pending' || groups.pending.length > 0)
    .map(kind => ({kind, threads: groups[kind].sort(newestThreadFirst)}));
}
