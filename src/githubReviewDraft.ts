import type {PendingReview, ReviewEvent, ReviewInput} from '../shared/githubChanges';
import type {PullDetail} from '../shared/githubPullRequests';
import type {ChangeNotice} from './githubChangesData';

export interface ReviewContext {
  pending?: PendingReview | null;
  error?: ChangeNotice;
  login: string;
  detail: Pick<PullDetail, 'author' | 'headSha'>;
}

interface ReviewState {
  event: ReviewEvent;
  headSha?: string;
  pendingId?: string;
  pendingCount?: number;
  body?: string;
  busy?: boolean;
  error?: ChangeNotice;
}

export function reviewFields(state: ReviewState, {login, detail, pending, error}: ReviewContext) {
  const own = detail.author.toLowerCase() === login.toLowerCase();
  const count = pending?.comments.length ?? 0;
  // An explicit approval or change request belongs to exactly one revision and pending review.
  const same = state.headSha === detail.headSha && state.pendingId === pending?.id && state.pendingCount === count;
  const event = own || !same ? 'COMMENT' : state.event;
  const body = state.body ?? pending?.body ?? '';
  const required = event === 'REQUEST_CHANGES' || (event === 'COMMENT' && count === 0);
  const disabled = !!state.busy || pending === undefined || !!error || (required && !body.trim());
  return {own, event, body, count, required, disabled};
}

// Keep the form and in-flight submission together when switching PRs or tabs.
export function createReviewDraft() {
  let state: ReviewState = {event: 'COMMENT'};
  const listeners = new Set<() => void>();
  function update(next: ReviewState) {
    state = next;
    listeners.forEach(listener => listener());
  }

  return {
    read: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    edit(context: ReviewContext, change: {event?: ReviewEvent; body?: string}) {
      if (state.busy) return;
      const {event, count} = reviewFields(state, context);
      // Only retain text typed in Revu. A pending summary on GitHub may disappear independently.
      update({event: change.event ?? event, body: change.body ?? state.body, headSha: context.detail.headSha,
        pendingId: context.pending?.id, pendingCount: count});
    },
    async submit(context: ReviewContext, send: (input: ReviewInput) => Promise<ChangeNotice | undefined>) {
      const {event, body, disabled} = reviewFields(state, context);
      if (disabled) return false;
      const previous = state;
      const {pending, detail} = context;
      update({...state, busy: true, error: undefined});
      let failure;
      try {
        failure = await send({
          event, body, headSha: detail.headSha, pendingId: pending?.id, pendingCount: pending?.comments.length
        });
      } catch {
        failure = {message: 'Unable to submit review. Refresh and try again.'};
      }
      update(failure ? {...previous, error: failure} : {event: 'COMMENT'});
      return !failure;
    }
  };
}
export type ReviewDraft = ReturnType<typeof createReviewDraft>;
