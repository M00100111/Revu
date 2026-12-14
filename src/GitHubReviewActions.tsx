import {useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import type {ReviewInput, ReviewThread} from '../shared/githubChanges';
import type {ChangeNotice} from './githubChangesData';
import {conversationGroups} from './githubConversations';
import {threadLocation} from './githubDiscussionLayout';
import {reviewFields, type ReviewContext, type ReviewDraft} from './githubReviewDraft';
import Icon from './Icon';
import {usePanelWindow} from './PanelPortal';
import './GitHubReviewActions.css';

export {createReviewDraft, type ReviewDraft} from './githubReviewDraft';

export function useReviewPopover() {
  const panel = usePanelWindow();
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const menu = popover.current!;
    const page = menu.closest('.github-page');
    const toolbar = menu.parentElement!;
    const fit = () => {
      const bounds = toolbar.getBoundingClientRect();
      const available = (page?.getBoundingClientRect().bottom ?? panel.innerHeight) - bounds.bottom - 8;
      menu.style.maxHeight = Math.max(0, Math.min(420, available)) + 'px';
      if (menu.classList.contains('github-thread-list')) {
        const offset = button.getBoundingClientRect().left - bounds.left;
        menu.style.left = Math.max(8, Math.min(offset, bounds.width - menu.offsetWidth - 8)) + 'px';
      }
    };
    fit();
    const observer = new panel.ResizeObserver(fit);
    if (page) observer.observe(page);
    observer.observe(toolbar);
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(button) && !path.includes(menu)) setOpen(false);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      setOpen(false);
      button.focus();
    };
    panel.addEventListener('pointerdown', outside);
    panel.addEventListener('focusin', outside);
    panel.addEventListener('keydown', keydown);
    return () => {
      observer.disconnect();
      panel.removeEventListener('pointerdown', outside);
      panel.removeEventListener('focusin', outside);
      panel.removeEventListener('keydown', keydown);
    };
  }, [panel, open]);

  return {trigger, popover, open, setOpen};
}

export function ChangeAlert({error, manageAccess, className}: {
  error: ChangeNotice; manageAccess: () => void; className?: string;
}) {
  return <div role="alert" className={className}>
    {error.message}
    {error.accessDenied && <button type="button" className="github-pr-access" onClick={manageAccess}>Manage access</button>}
  </div>;
}

interface ConversationsProps {
  threads?: ReviewThread[];
  error?: ChangeNotice;
  manageAccess: () => void;
  onJump: (thread: ReviewThread) => void;
}

const threadTime = new Intl.DateTimeFormat('sv-SE', {dateStyle: 'short', timeStyle: 'medium'});
const groupLabels = {pending: 'Pending', unresolved: 'Unresolved', resolved: 'Resolved'};

function ThreadButton({thread, pendingGroup, onJump}: Pick<ConversationsProps, 'onJump'> & {
  thread: ReviewThread; pendingGroup: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const {avatar, author, date, body} = thread;
  const location = threadLocation(thread);
  const pending = !pendingGroup && thread.comments?.some(comment => comment.pending);
  return <button type="button" className="github-thread" onClick={() => onJump(thread)}>
    {avatar && !failed ? <img src={avatar} width={20} height={20} alt="" referrerPolicy="no-referrer"
      onError={() => setFailed(true)}/> : <Icon name="prAssigned" size={20}/>}
    <span className="github-thread-info">
      <span><strong>{author}</strong>
        {Number.isFinite(Date.parse(date)) && <time dateTime={date}>{threadTime.format(new Date(date))}</time>}
      </span>
      <span title={body}>{body}</span>
      <span className="github-thread-location">
        <span title={location}>{location}</span>
        {pending && <small>Pending</small>}
        {thread.outdated && <small>Outdated</small>}
      </span>
    </span>
  </button>;
}

export function ConversationsButton({threads, error, manageAccess, onJump}: ConversationsProps) {
  const {trigger, popover, open, setOpen} = useReviewPopover();
  const groups = useMemo(() => open && threads ? conversationGroups(threads) : [], [open, threads]);
  const jump = (thread: ReviewThread) => {
    setOpen(false);
    onJump(thread);
  };

  return <>
    <button type="button" ref={trigger} className="icon-button github-conversations" title="Conversations"
      aria-label="Conversations" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="prConversations" size={20}/>
    </button>
    {open && <div className="github-review-popover github-thread-list" ref={popover}
      role="dialog" aria-label="Jump to conversation" data-panel-scroll>
      <header>Jump to conversation</header>
      {error && <ChangeAlert error={error} manageAccess={manageAccess}/>}
      {!error && !threads && <div role="status">Loading conversations…</div>}
      {groups.map(({kind, threads: items}) => <details key={kind} open={kind !== 'resolved'} data-group={kind}>
        <summary><Icon name={kind === 'resolved' ? 'prResolved' : 'prUnresolved'} size={15}/>
          {groupLabels[kind]} conversations ({items.length})
          {items.length > 0 && <Icon name="down" size={12}/>}
        </summary>
        {items.map(thread => <ThreadButton key={thread.id} thread={thread} pendingGroup={kind === 'pending'} onJump={jump}/>)}
      </details>)}
    </div>}
  </>;
}

interface ReviewProps extends ReviewContext {
  draft: ReviewDraft;
  manageAccess: () => void;
  onSubmit: (input: ReviewInput) => Promise<ChangeNotice | undefined>;
}

const choices = [
  ['COMMENT', 'Comment'],
  ['APPROVE', 'Approve'],
  ['REQUEST_CHANGES', 'Request changes']
] as const;

export function ReviewButton(props: ReviewProps) {
  const {pending, error, draft, onSubmit, manageAccess} = props;
  const {trigger, popover, open, setOpen} = useReviewPopover();
  const name = useId();
  const state = useSyncExternalStore(draft.subscribe, draft.read);
  const {own, event, body, count, required, disabled} = reviewFields(state, props);

  async function submit() {
    if (await draft.submit(props, onSubmit)) setOpen(false);
  }

  return <>
    <button type="button" ref={trigger} className="github-review-button github-review-toggle"
      aria-label={count ? 'Review changes (' + count + ' pending)' : 'Review changes'}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span>Review<span> changes</span></span>
      {count > 0 && <span className="github-review-count">{count}</span>}
    </button>
    {open && <div className="github-review-popover github-review-form" ref={popover}
      role="dialog" aria-label="Finish your review" data-panel-scroll>
      <header>Finish your review
        <button type="button" className="icon-button" aria-label="Close" onClick={() => setOpen(false)}>
          <Icon name="close" size={14}/>
        </button>
      </header>
      {error && <ChangeAlert error={error} manageAccess={manageAccess}/>}
      {!error && pending === undefined && <div role="status">Loading pending review…</div>}
      {pending && count > 0 && <details>
        <summary><span>{count} pending {count === 1 ? 'comment' : 'comments'}</span><Icon name="down" size={12}/></summary>
        {pending.comments.map(({path, line, body}, index) => <div className="github-pending-comment" key={index}>
          <strong>{path}{line != null && ':' + line}</strong>
          {body}
        </div>)}
      </details>}
      <div className="github-review-fields">
        <textarea aria-label="Review comment" placeholder="Leave a comment" value={body} rows={4} required={required}
          disabled={state.busy} onChange={e => draft.edit(props, {body: e.currentTarget.value})}/>
        {choices.map(([value, label]) => <label key={value}>
          <input type="radio" name={name} value={value} checked={event === value}
            disabled={state.busy || (own && value !== 'COMMENT')}
            onChange={() => draft.edit(props, {event: value})}/>
          {label}
        </label>)}
        {own && <small>You can only comment on your own pull request.</small>}
      </div>
      {state.error && !error && <ChangeAlert error={state.error} manageAccess={manageAccess}/>}
      <footer>
        <button type="button" className="github-review-button" disabled={disabled} onClick={submit}>
          {state.busy ? 'Submitting…' : 'Submit review'}
        </button>
      </footer>
    </div>}
  </>;
}
